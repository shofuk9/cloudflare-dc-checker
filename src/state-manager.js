// ============================================================
// Workers KV を使用した状態管理モジュール
// 前回のデータセンターステータスを保存・取得する
// ============================================================

const KV_KEY_STATUSES = 'dc_statuses';
const KV_KEY_LAST_CHECK = 'last_check';

/**
 * KV から前回のデータセンターステータスを取得
 * @param {KVNamespace} kv - Workers KV ネームスペース
 * @returns {Promise<Object|null>} 前回のステータスオブジェクト、または初回の場合は null
 */
export async function getPreviousStatuses(kv) {
  const data = await kv.get(KV_KEY_STATUSES, { type: 'json' });
  return data;
}

/**
 * 現在のデータセンターステータスを KV に保存
 * 前回値と内容が同じ場合は書き込みをスキップする（KV書き込み回数の節約）
 * @param {KVNamespace} kv - Workers KV ネームスペース
 * @param {Map<string, {name: string, status: string, iataCode: string}>} statuses - 現在のステータス
 * @param {Object|null} previous - 前回のステータス（KVから取得）。差分判定に使用
 * @returns {Promise<boolean>} 実際に書き込んだ場合は true、変化なしでスキップした場合は false
 */
export async function saveCurrentStatuses(kv, statuses, previous) {
  // Map を通常のオブジェクトに変換して保存
  const obj = {};
  for (const [id, data] of statuses) {
    obj[id] = data;
  }

  // 前回値と内容が同じなら書き込まない
  if (previous && !hasStatusDiff(obj, previous)) {
    return false;
  }

  await kv.put(KV_KEY_STATUSES, JSON.stringify(obj));
  await kv.put(KV_KEY_LAST_CHECK, new Date().toISOString());
  return true;
}

/**
 * 現在と前回のステータスオブジェクトに差分があるか判定
 * キーの順序に依存せず、各DCの status を比較する
 * @param {Object} current - 現在のステータス（id をキーとするオブジェクト）
 * @param {Object} previous - 前回のステータス（id をキーとするオブジェクト）
 * @returns {boolean} 差分があれば true
 */
function hasStatusDiff(current, previous) {
  const ids = new Set([...Object.keys(current), ...Object.keys(previous)]);
  for (const id of ids) {
    if (current[id]?.status !== previous[id]?.status) return true;
  }
  return false;
}

/**
 * 現在と前回のステータスを比較し、変化を検知
 * @param {Map<string, {name: string, status: string, iataCode: string}>} current - 現在のステータス
 * @param {Object|null} previous - 前回のステータス（KVから取得）
 * @returns {{incidents: Array, recoveries: Array, maintenanceStart: Array, maintenanceEnd: Array}}
 */
export function detectChanges(current, previous) {
  const changes = {
    incidents: [],       // 新規障害（partial_outage, major_outage, degraded_performance）
    recoveries: [],      // 復旧（operational に戻った）
    maintenanceStart: [], // メンテナンス開始
    maintenanceEnd: [],   // メンテナンス終了
  };

  // 初回実行時は変化なし（ベースラインを保存するのみ）
  if (!previous) {
    return changes;
  }

  for (const [id, currentData] of current) {
    const prevData = previous[id];
    const prevStatus = prevData ? prevData.status : null;
    const currStatus = currentData.status;

    // ステータスに変化がない場合はスキップ
    if (prevStatus === currStatus) continue;

    // 新しいデータセンター（前回のデータにない場合）で異常ステータスの場合
    // または ステータスが変化した場合
    if (currStatus === 'operational') {
      // 復旧: 何らかの異常状態から operational に戻った
      if (prevStatus && prevStatus !== 'operational') {
        if (prevStatus === 'under_maintenance') {
          changes.maintenanceEnd.push({
            ...currentData,
            previousStatus: prevStatus,
          });
        } else {
          changes.recoveries.push({
            ...currentData,
            previousStatus: prevStatus,
          });
        }
      }
    } else if (currStatus === 'under_maintenance') {
      // メンテナンス開始
      if (prevStatus !== 'under_maintenance') {
        changes.maintenanceStart.push({
          ...currentData,
          previousStatus: prevStatus || 'unknown',
        });
      }
    } else {
      // 障害発生: partial_outage, major_outage, degraded_performance
      if (prevStatus !== currStatus) {
        changes.incidents.push({
          ...currentData,
          previousStatus: prevStatus || 'unknown',
        });
      }
    }
  }

  return changes;
}
