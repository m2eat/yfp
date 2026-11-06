export function workEpochHeader(workEpoch: number): HeadersInit {
  return { "x-yfp-work-epoch": String(workEpoch) };
}
