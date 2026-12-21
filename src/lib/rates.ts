import { supabase } from './supabase'
import { useLive } from './useLive'

/** The broker's rate for a load (office only; drivers can't read it). */
export function useLoadRate(loadId: string | undefined) {
  const { rows } = useLive<{ load_id: string; rate: number }>(
    ['load_rates'],
    () => supabase.from('load_rates').select('load_id,rate').eq('load_id', loadId ?? ''),
    [loadId],
  )
  return rows[0] ? Number(rows[0].rate) : null
}

/** "$3,100.00" or "3100" -> 3100; "" -> null; anything else -> NaN */
export function parseRate(text: string): number | null {
  const t = text.replace(/[$,\s]/g, '')
  if (!t) return null
  const n = Number(t)
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : NaN
}

export async function saveLoadRate(orgId: string, loadId: string, text: string) {
  const rate = parseRate(text)
  if (Number.isNaN(rate)) throw new Error('The rate must be a number, like 2450 or 2450.00.')
  if (rate === null) {
    const { error } = await supabase.from('load_rates').delete().eq('load_id', loadId)
    if (error) throw error
    return
  }
  const { error } = await supabase.from('load_rates').upsert({ load_id: loadId, org_id: orgId, rate })
  if (error) throw error
}
