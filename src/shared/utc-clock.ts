export const utcClock = (iso?: string) => {
  const date = iso ? new Date(iso) : undefined
  return date && Number.isFinite(date.getTime())
    ? `${date.toISOString().slice(11, 19)} (UTC)`
    : '--:--:-- (UTC)'
}
