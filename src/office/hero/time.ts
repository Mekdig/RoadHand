/** Wall-clock minutes for a local date + time,: minutes since 1970 on the local wall clock. */
export const wallMin = (date: string | null, time: string | null) =>
  date ? Date.parse(`${date}T00:00:00Z`) / 60000 + (time ? Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5)) : 12 * 60) : null

