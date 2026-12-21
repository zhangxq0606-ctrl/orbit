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
