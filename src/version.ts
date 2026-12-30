export function compare(a: string, b: string) {
  const left = a.split(".").map(Number),
    right = b.split(".").map(Number);
  for (let i = 0; i < 3; i++)
    if (left[i] !== right[i]) return Math.sign(left[i] - right[i]);
  return 0;
}
export function canUpdate(current: string, remote: string, fresh: boolean) {
  return !!current && !!remote && fresh && compare(current, remote) < 0;
}
export function isMultiVersionGap(current: string, remote: string) {
  if (!current || !remote || compare(current, remote) >= 0) return false;
  const a = current.split(".").map(Number);
  const b = remote.split(".").map(Number);
  if (
    a.length !== 3 ||
    b.length !== 3 ||
    a.some((n) => !Number.isInteger(n)) ||
    b.some((n) => !Number.isInteger(n))
  ) {
    return false;
  }
  const [aMaj, aMin, aPat] = a;
  const [bMaj, bMin, bPat] = b;
  if (bMaj - aMaj >= 2) return true;
  if (bMaj - aMaj === 1) return bMin > 0 || bPat > 0;
  if (bMin - aMin >= 2) return true;
  if (bMin - aMin === 1) return bPat > 0;
  return bPat - aPat >= 2;
}
