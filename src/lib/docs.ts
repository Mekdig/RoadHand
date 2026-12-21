import { supabase } from './supabase'
import { safeFileName } from './format'
import type { DocType, LoadDoc } from './types'

const BUCKET = 'documents'

/** Upload a file to <org>/<load>/... and record it on the load. */
export async function uploadLoadDoc(
  orgId: string,
  loadId: string,
  docType: DocType,
  file: Blob,
  filename: string,
): Promise<LoadDoc> {
  // Invoices sit in their own folder so drivers can't open them
  const folder = docType === 'Invoice' ? 'invoices/' : ''
  const path = `${orgId}/${loadId}/${folder}${Date.now()}-${safeFileName(filename)}`
  const up = await supabase.storage.from(BUCKET).upload(path, file, {
    contentType: file.type || 'application/octet-stream',
    upsert: false,
  })
  if (up.error) throw up.error
  const { data, error } = await supabase
    .from('load_docs')
    .insert({ org_id: orgId, load_id: loadId, doc_type: docType, filename, storage_path: path })
    .select()
    .single<LoadDoc>()
  if (error) throw error
  return data
}

/** Short-lived link to view a stored document. */
export async function docUrl(doc: Pick<LoadDoc, 'storage_path'>, seconds = 60 * 10) {
  const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(doc.storage_path, seconds)
  if (error) throw error
  return data.signedUrl
}

export async function openDoc(doc: Pick<LoadDoc, 'storage_path'>) {
  const w = window.open('', '_blank')
  try {
    const url = await docUrl(doc)
    if (w) w.location.href = url
    else window.location.href = url
  } catch (e) {
    w?.close()
    throw e
  }
}
