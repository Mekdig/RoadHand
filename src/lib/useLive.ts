import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { DATA_CHANGED, errorMessage, supabase } from './supabase'

let channelSeq = 0

/**
 * Run a query and re-run it whenever rows in `tables` change (Supabase Realtime).
 * Row-level security decides what comes back, so a simple reload is always correct.
 */
export function useLive<T>(
  tables: string[],
  query: () => PromiseLike<{ data: unknown; error: unknown }>,
  deps: unknown[] = [],
) {
  const [rows, setRows] = useState<T[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const queryRef = useRef(query)
  useLayoutEffect(() => {
    queryRef.current = query
  })

  const reload = useCallback(async () => {
    const { data, error } = await queryRef.current()
    if (error) setError(errorMessage(error))
    else {
      setError(null)
      setRows((data ?? []) as T[])
    }
    setLoading(false)
  }, [])

  useEffect(() => {
    void reload()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reload, ...deps])

  const key = tables.join(',')
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const ch = supabase.channel(`live:${key}:${++channelSeq}`)
    for (const table of key.split(',')) {
      ch.on('postgres_changes', { event: '*', schema: 'public', table }, () => {
        clearTimeout(timer)
        timer = setTimeout(() => void reload(), 150)
      })
    }
    ch.subscribe()
    const onLocalChange = () => {
      clearTimeout(timer)
      timer = setTimeout(() => void reload(), 50)
    }
    window.addEventListener(DATA_CHANGED, onLocalChange)
    return () => {
      clearTimeout(timer)
      window.removeEventListener(DATA_CHANGED, onLocalChange)
      void supabase.removeChannel(ch)
    }
  }, [key, reload])

  return { rows, loading, error, reload, setRows }
}
