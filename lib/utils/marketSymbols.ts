export function normalizeSymbol(symbol:string):string {
  let decoded=symbol;
  try { decoded=decodeURIComponent(symbol); } catch { return ''; }
  return decoded.trim().toUpperCase().replace(/^(0050|2330|2317|2454|2308|3711|1303|2383|2891|2881|2303)\.TW$/, '$1');
}
