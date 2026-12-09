// The connection, as the OS describes it: Skathi's `skathi:network` (`navigator.connection` with the
// `network` feature on the `skathi` line of Cargo.toml). The update reads it to keep a background
// download off a connection billed by use, and to check again when the network comes back.
import { network } from 'skathi:network';

/** The OS says the connection is billed by use, roaming, or over its data limit. Unknown is not. */
export function costlyConnection(): boolean {
  try {
    return network.metered === true || network.roaming === true || network.overDataLimit === true;
  } catch {
    return false;
  }
}

/**
 * `then` runs when the network comes back or stops being costly (`online`, and `change` when it
 * leaves a metered connection). Returns the unsubscribe.
 */
export function onConnectionBetter(then: () => void): () => void {
  let costly = costlyConnection();
  let online = network.online;
  const changed = () => {
    const nowCostly = costlyConnection();
    const nowOnline = network.online;
    if ((nowOnline && !online) || (costly && !nowCostly && nowOnline)) then();
    costly = nowCostly;
    online = nowOnline;
  };
  network.addEventListener('change', changed);
  network.addEventListener('online', changed);
  return () => {
    network.removeEventListener('change', changed);
    network.removeEventListener('online', changed);
  };
}
