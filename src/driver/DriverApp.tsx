import { useEffect, useState, type FormEvent } from 'react'
import { ProfileModal } from '../screens/Profile'
import { useAuth } from '../auth/AuthProvider'
import { supabase, errorMessage } from '../lib/supabase'
import { useLive } from '../lib/useLive'
import { LANGS, k, translator } from '../lib/i18n'
import { fmtDate, fmtDateTime, fmtTime, mapsUrl } from '../lib/format'
import { imagesToPdf } from '../lib/export'
import { openDoc, uploadLoadDoc } from '../lib/docs'
import {
  DOC_TYPES,
  LOAD_FLOW,
  REQUEST_TYPES,
  type Chat,
  type DocType,
  type Driver,
  type DriverRequest,
  type Load,
  type LoadDoc,
  type Profile,
  type RequestType,
} from '../lib/types'
import { Logo, Modal } from '../ui/ui'
import { ThemeSelect } from '../ui/ThemeSelect'
import { ChatRoom } from '../office/pages2'
import { DEFAULT_SETTINGS, money, saveBlob, settlementPdf } from '../lib/invoicePdf'
import type { Settlement } from '../lib/types'

type Tab = 'load' | 'docs' | 'requests' | 'pay' | 'chat'

/**
 * The driver's phone app. Also used by a dispatcher acting for one of their drivers
 * (`actingFor`), in which case status changes and requests are recorded on the driver's behalf.
 */
export function DriverApp({ actingFor, onExit }: { actingFor?: Driver; onExit?: () => void }) {
  const { profile, refreshProfile, signOut } = useAuth()
  const [pwOpen, setPwOpen] = useState(false)
  const me = profile!
  const acting = !!actingFor
  const [lang, setLang] = useState(acting ? 'en' : me.lang || 'en')
  const t = translator(lang)
  const [tab, setTab] = useState<Tab>('load')
  const [toast, setToast] = useState<string | null>(null)
  const flash = (m: string) => {
    setToast(m)
    setTimeout(() => setToast(null), 2500)
  }

  const { rows: driverRows } = useLive<Driver>(
    ['drivers'],
    () =>
      acting
        ? supabase.from('drivers').select('*').eq('id', actingFor!.id)
        : supabase.from('drivers').select('*').eq('profile_id', me.id),
    [actingFor?.id],
  )
  const driver = actingFor ?? driverRows[0]

  const { rows: loads } = useLive<Load>(
    ['loads'],
    () =>
      driver
        ? supabase.from('loads').select('*').eq('driver_id', driver.id).order('pickup_date', { ascending: true, nullsFirst: false })
        : Promise.resolve({ data: [], error: null }),
    [driver?.id],
  )
  const active = loads.filter((l) => l.status !== 'Empty')
  const current = active[0]

  const { rows: people } = useLive<Profile>(['profiles'], () => supabase.from('profiles').select('*'))

  const actingId = actingFor?.id
  const actingName = actingFor?.name
  useEffect(() => {
    if (actingId) {
      void supabase.from('audit_log').insert({
        org_id: me.org_id,
        actor: me.id,
        on_behalf_of_driver: actingId,
        action: `Opened driver view for ${actingName}`,
      })
    }
  }, [actingId, actingName, me.id, me.org_id])

  async function changeLang(v: string) {
    setLang(v)
    if (!acting) {
      await supabase.from('profiles').update({ lang: v }).eq('id', me.id)
      void refreshProfile()
    }
  }

  return (
    <div className="phone" dir={lang === 'ar' ? 'rtl' : 'ltr'} lang={lang}>
      {acting && (
        <div className="banner" dir="ltr" style={{ marginTop: 12 }}>
          <span>
            Acting for <b>{actingFor!.name}</b>. Your actions are recorded on their behalf.
          </span>
          <button className="small" onClick={onExit}>
            Exit driver view
          </button>
        </div>
      )}
      <div className="dhead">
        <div>
          <Logo size="sm" />
          <div className="muted small-text" style={{ marginTop: 4 }}>
            {t('hi')}, {driver?.name ?? me.name}
            {driver?.truck ? ` · ${driver.truck}` : ''}
          </div>
        </div>
        <div className="row">
          <select aria-label={t('lang')} value={lang} onChange={(e) => changeLang(e.target.value)} style={{ width: 'auto' }}>
            {LANGS.map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
          {!acting && (
            <>
              <ThemeSelect />
              <button className="small" onClick={() => setPwOpen(true)}>
                {t('profile')}
              </button>
              <button className="small" onClick={() => void signOut()}>
                {t('signout')}
              </button>
              {pwOpen && (
                <ProfileModal
                  onClose={() => setPwOpen(false)}
                  labels={{
                    title: t('profile'), name: t('pf_name'), phone: t('pf_phone'), email: t('pf_email'), role: t('pf_role'),
                    carrier: t('pf_carrier'), save: t('pf_save'), saving: t('saving'), saved: t('pf_saved'), cancel: t('pw_cancel'),
                    changeEmail: t('pf_change_email'), newEmail: t('pf_new_email'), sendLink: t('pf_send_link'),
                    emailSent: t('pf_email_sent'), pending: t('pf_pending'), password: t('pw_title'),
                  }}
                  passwordLabels={{
                    title: t('pw_title'), current: t('pw_current'), next: t('pw_new'), confirm: t('pw_confirm'),
                    mismatch: t('pw_mismatch'), short: t('pw_short'), wrongCurrent: t('pw_wrong'), save: t('pw_save'),
                    saving: t('saving'), done: t('pw_done'), cancel: t('pw_cancel'),
                  }}
                />
              )}
            </>
          )}
        </div>
      </div>

      <div className="tabs" style={{ marginBottom: 12 }}>
        {(['load', 'docs', 'requests', 'pay', 'chat'] as Tab[])
          .filter((x) => !(acting && (x === 'chat' || x === 'pay')))
          .map((x) => (
            <button key={x} className={tab === x ? 'on' : ''} onClick={() => setTab(x)}>
              {t(x)}
            </button>
          ))}
      </div>

      {!driver ? (
        <div className="card pad muted">{t('noload')}</div>
      ) : tab === 'load' ? (
        <LoadTab current={current} upcoming={active.slice(1)} t={t} acting={acting} onError={() => flash(t('error'))} />
      ) : tab === 'docs' ? (
        <DocsTab driver={driver} loads={loads} current={current} t={t} flash={flash} />
      ) : tab === 'requests' ? (
        <RequestsTab driver={driver} current={current} loads={loads} t={t} flash={flash} />
      ) : tab === 'pay' ? (
        <PayTab driver={driver} t={t} flash={flash} />
      ) : (
        <DriverChats me={me} people={people} t={t} />
      )}
      {toast && <div className="toast">{toast}</div>}
    </div>
  )
}

type T = ReturnType<typeof translator>

/** The driver's own pay statements (issued or paid), read-only. */
function PayTab({ driver, t, flash }: { driver: Driver; t: T; flash: (m: string) => void }) {
  const { org } = useAuth()
  const { rows } = useLive<Settlement>(
    ['settlements'],
    () => supabase.from('settlements').select('*').eq('driver_id', driver.id).order('period_end', { ascending: false }),
    [driver.id],
  )
  const shown = rows.filter((s) => s.status === 'Issued' || s.status === 'Paid')
  const ytdOf = (s: Settlement) =>
    shown
      .filter((x) => x.period_end.slice(0, 4) === s.period_end.slice(0, 4) && x.period_end <= s.period_end)
      .reduce((a, x) => a + Number(x.net), 0)
  const [year] = useState(() => new Date().getFullYear().toString())
  const ytdNow = shown.filter((x) => x.period_end.slice(0, 4) === year).reduce((a, x) => a + Number(x.net), 0)
  if (shown.length === 0) return <div className="card pad muted">{t('pay_none')}</div>
  return (
    <div className="stack">
      <div className="card pad row between">
        <span className="muted">{t('pay_ytd')} {year}</span>
        <b style={{ fontSize: 20 }} dir="ltr">
          {money(ytdNow)}
        </b>
      </div>
      {shown.map((s) => (
        <div key={s.id} className="card pad stack" style={{ gap: 6 }}>
          <div className="row between">
            <b>
              {fmtDate(s.period_start)} – {fmtDate(s.period_end)}
            </b>
            <span className={s.status === 'Paid' ? 'pill ok' : 'pill warn'}>{s.status === 'Paid' ? t('pay_paid') : t('pay_issued')}</span>
          </div>
          <div className="muted small-text" dir="ltr">
            {s.number}
            {s.truck ? ` · ${s.truck}` : ''} · {s.lines.filter((l) => l.kind === 'load').length} {t('pay_loads')} · {t('pay_gross')} {money(Number(s.gross))} · {t('pay_ded')} {money(Number(s.deductions))}
          </div>
          <div className="row between">
            <span>
              {t('pay_net')} <b style={{ fontSize: 20 }} dir="ltr">{money(Number(s.net))}</b>
            </span>
            <button
              className="small"
              onClick={() =>
                void settlementPdf(s, driver.name, DEFAULT_SETTINGS, org?.name ?? '', ytdOf(s))
                  .then((b) => saveBlob(b, `Settlement ${s.number}.pdf`))
                  .catch(() => flash(t('error')))
              }
            >
              {t('pay_pdf')}
            </button>
          </div>
        </div>
      ))}
    </div>
  )
}

function LoadTab({
  current,
  upcoming,
  t,
  acting,
  onError,
}: {
  current?: Load
  upcoming: Load[]
  t: T
  acting: boolean
  onError: () => void
}) {
  const [busy, setBusy] = useState(false)
  if (!current) return <div className="card pad muted">{t('noload')}</div>
  const i = LOAD_FLOW.indexOf(current.status)
  const next = LOAD_FLOW[i + 1]
  async function advance() {
    setBusy(true)
    const { error } = await supabase.rpc('set_load_status', { p_load: current!.id, p_status: next, p_on_behalf: acting })
    setBusy(false)
    if (error) onError()
  }
  return (
    <div className="stack">
      <div className="card pad">
        <div className="row between">
          <b>{current.load_no}</b>
          <span className="pill burg">{t('st_' + k(current.status))}</span>
        </div>
        <div className="steps">
          {LOAD_FLOW.map((s, j) => (
            <i key={s} className={j <= i ? 'd' : ''} />
          ))}
        </div>
        <div className="muted small-text">{t('pickup')}</div>
        <div className="b" dir="auto">{current.origin}</div>
        <div className="small-text">
          {fmtDate(current.pickup_date)} · {fmtTime(current.pickup_time)}
        </div>
        <a className="small-text" href={mapsUrl(current.origin)} target="_blank" rel="noopener noreferrer">
          {t('nav')} ↗
        </a>
        <div className="muted small-text" style={{ marginTop: 10 }}>
          {t('delivery')}
        </div>
        <div className="b" dir="auto">{current.dest}</div>
        <div className="small-text">
          {fmtDate(current.delivery_date)} · {fmtTime(current.delivery_time)}
        </div>
        <a className="small-text" href={mapsUrl(current.dest)} target="_blank" rel="noopener noreferrer">
          {t('nav')} ↗
        </a>
      </div>
      {current.dock && (
        <div className="card pad">
          <div className="muted small-text">{t('dock')}</div>
          <div dir="auto">{current.dock}</div>
        </div>
      )}
      {next ? (
        <button className="primary big" disabled={busy} onClick={advance}>
          {t('go_' + k(current.status))} → {t('st_' + k(next))}
        </button>
      ) : (
        <div className="card pad muted">{t('done')}</div>
      )}
      {upcoming.length > 0 && (
        <div className="card pad">
          <div className="muted small-text" style={{ marginBottom: 6 }}>
            {t('upcoming')}
          </div>
          {upcoming.map((l) => (
            <div key={l.id} className="small-text" style={{ padding: '3px 0' }} dir="ltr">
              <b>{l.load_no}</b> · {fmtDate(l.pickup_date)} · {l.origin.split(',').slice(-2).join(',')} →{' '}
              {l.dest.split(',').slice(-2).join(',')}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function DocsTab({
  driver,
  loads,
  current,
  t,
  flash,
}: {
  driver: Driver
  loads: Load[]
  current?: Load
  t: T
  flash: (m: string) => void
}) {
  const ids = loads.map((l) => l.id)
  const { rows: docs } = useLive<LoadDoc>(
    ['load_docs'],
    () =>
      ids.length
        ? supabase.from('load_docs').select('*').in('load_id', ids).order('created_at', { ascending: false })
        : Promise.resolve({ data: [], error: null }),
    [ids.join(',')],
  )
  const [scan, setScan] = useState<'scan' | 'file' | null>(null)
  const loadNo = (id: string) => loads.find((l) => l.id === id)?.load_no
  void driver
  return (
    <div className="stack">
      <button className="primary big" disabled={!current} onClick={() => setScan('scan')}>
        📷 {t('scan')}
      </button>
      <button disabled={!current} onClick={() => setScan('file')}>
        {t('upload')}
      </button>
      {docs.length === 0 ? (
        <div className="card pad muted">{t('nodocs')}</div>
      ) : (
        docs.map((d) => (
          <div key={d.id} className="card pad row between">
            <span className="small-text">
              📄 <b>{t('dt_' + d.doc_type)}</b> · {loadNo(d.load_id)}
              <div className="muted">{fmtDateTime(d.created_at)}</div>
            </span>
            <button className="small" onClick={() => openDoc(d).catch(() => flash(t('error')))}>
              ↗
            </button>
          </div>
        ))
      )}
      {scan && current && (
        <ScanModal mode={scan} load={current} t={t} onClose={() => setScan(null)} onSaved={() => flash(t('saved'))} />
      )}
    </div>
  )
}

function ScanModal({
  mode,
  load,
  t,
  onClose,
  onSaved,
}: {
  mode: 'scan' | 'file'
  load: Load
  t: T
  onClose: () => void
  onSaved: () => void
}) {
  const [type, setType] = useState<DocType>(load.status === 'At Consignee' || load.status === 'Empty' ? 'POD' : 'BOL')
  const [files, setFiles] = useState<File[]>([])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  async function save(e: FormEvent) {
    e.preventDefault()
    if (!files.length) return
    setBusy(true)
    setErr(null)
    try {
      const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')
      if (mode === 'scan') {
        const pdf = await imagesToPdf(files)
        await uploadLoadDoc(load.org_id, load.id, type, pdf, `${type}-${load.load_no}-${stamp}.pdf`)
      } else {
        for (const f of files) await uploadLoadDoc(load.org_id, load.id, type, f, f.name)
      }
      onSaved()
      onClose()
    } catch (e2) {
      setErr(errorMessage(e2) || t('error'))
      setBusy(false)
    }
  }
  return (
    <Modal title={mode === 'scan' ? t('scan') : t('upload')} onClose={onClose}>
      <form className="stack" onSubmit={save}>
        <div className="muted small-text">
          {t('forload')} {load.load_no}
        </div>
        <label>
          {t('doctype')}
          <select value={type} onChange={(e) => setType(e.target.value as DocType)}>
            {DOC_TYPES.map((d) => (
              <option key={d} value={d}>
                {t('dt_' + d)}
              </option>
            ))}
          </select>
        </label>
        <label className="card pad" style={{ cursor: 'pointer', alignItems: 'center' }}>
          <span className="b">{mode === 'scan' ? t('photos') : t('upload')}</span>
          {files.length > 0 && (
            <span className="muted">
              {files.length} {t('pages')}
            </span>
          )}
          <input
            type="file"
            hidden
            multiple
            accept={mode === 'scan' ? 'image/*' : '.pdf,image/*'}
            {...(mode === 'scan' ? { capture: 'environment' as const } : {})}
            onChange={(e) => setFiles((prev) => [...prev, ...Array.from(e.target.files ?? [])])}
          />
        </label>
        {err && <p className="error">{err}</p>}
        <button className="primary big" disabled={busy || !files.length}>
          {busy ? t('saving') : mode === 'scan' ? t('makepdf') : t('upload')}
        </button>
      </form>
    </Modal>
  )
}

function RequestsTab({
  driver,
  current,
  loads,
  t,
  flash,
}: {
  driver: Driver
  current?: Load
  loads: Load[]
  t: T
  flash: (m: string) => void
}) {
  const { rows } = useLive<DriverRequest>(
    ['requests'],
    () => supabase.from('requests').select('*').eq('by_driver', driver.id).order('created_at', { ascending: false }),
    [driver.id],
  )
  const [type, setType] = useState<RequestType | null>(null)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const loadNo = (id: string) => loads.find((l) => l.id === id)?.load_no
  async function send() {
    if (!type || !current) return
    setBusy(true)
    const { error } = await supabase.from('requests').insert({
      org_id: current.org_id,
      load_id: current.id,
      type,
      note: note.trim() || null,
      by_driver: driver.id,
    })
    setBusy(false)
    if (error) return flash(t('error'))
    setType(null)
    setNote('')
    flash(t('sent'))
  }
  return (
    <div className="stack">
      <div className="card pad stack">
        <b>{t('newreq')}</b>
        <div className="rtype">
          {REQUEST_TYPES.map((x) => (
            <button key={x} className={type === x ? 'on' : ''} onClick={() => setType(x)}>
              {t('ty_' + x)}
            </button>
          ))}
        </div>
        <label>
          {t('reason')}
          <textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <button className="primary big" disabled={!type || !current || busy} onClick={send}>
          {t('send')}
        </button>
      </div>
      {rows.length === 0 ? (
        <p className="muted">{t('norq')}</p>
      ) : (
        rows.map((r) => (
          <div key={r.id} className="card pad">
            <div className="row between">
              <b>{t('ty_' + r.type)}</b>
              <span className={r.status === 'Pending' ? 'pill warn' : 'pill ok'}>{t('rs_' + r.status)}</span>
            </div>
            <div className="muted small-text">
              {loadNo(r.load_id)} · {fmtDateTime(r.created_at)}
            </div>
            {r.note && <div className="small-text">{r.note}</div>}
          </div>
        ))
      )}
    </div>
  )
}

function DriverChats({ me, people, t }: { me: Profile; people: Profile[]; t: T }) {
  const { rows: chats } = useLive<Chat>(['chats', 'chat_members'], () => supabase.from('chats').select('*').order('name'))
  const [cur, setCur] = useState<string | null>(null)
  const active = chats.find((c) => c.id === cur) ?? chats[0]
  if (!active) return <div className="card pad muted">{t('nochat')}</div>
  return (
    <div className="stack">
      {chats.length > 1 && (
        <div className="row">
          {chats.map((c) => (
            <button key={c.id} className={c.id === active.id ? 'small primary' : 'small'} onClick={() => setCur(c.id)}>
              {c.name}
            </button>
          ))}
        </div>
      )}
      <ChatRoom chat={active} me={me} people={people} placeholder={t('typemsg')} sendLabel={t('send')} />
    </div>
  )
}
