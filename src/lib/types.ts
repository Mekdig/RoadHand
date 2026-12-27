export type Role = 'owner' | 'dispatcher' | 'driver' | 'staff'
export type Access = 'accounting' | 'safety'

export interface Profile {
  id: string
  org_id: string
  role: Role
  name: string
  email: string
  phone: string | null
  lang: string
  created_at: string | null
  /** Extra areas for dispatchers and staff (owners always have both) */
  access?: Access[]
}

export interface Org {
  id: string
  name: string
}

export const TASK_STATUSES = ['Open', 'In Progress', 'Done', 'Cancelled'] as const
export type TaskStatus = (typeof TASK_STATUSES)[number]

export const TASK_PRIORITIES = ['Low', 'Normal', 'High', 'Urgent'] as const
export type TaskPriority = (typeof TASK_PRIORITIES)[number]

export interface Task {
  id: string
  org_id: string
  title: string
  description: string | null
  assigned_to: string
  created_by: string
  load_id: string | null
  priority: TaskPriority
  status: TaskStatus
  due_at: string | null
  completed_at: string | null
  created_at: string
  updated_at: string
}

export type TaskDraft = Pick<Task, 'title' | 'description' | 'assigned_to' | 'priority' | 'due_at'>

export const LOAD_FLOW = ['Dispatched', 'At Pickup', 'Loaded', 'At Consignee', 'Empty'] as const
export type LoadStatus = (typeof LOAD_FLOW)[number]

export interface Load {
  id: string
  org_id: string
  load_no: string
  ref: string | null
  broker: string | null
  broker_email: string | null
  driver_id: string
  dispatcher_id: string
  origin: string
  dest: string
  pickup_date: string | null
  pickup_time: string | null
  delivery_date: string | null
  delivery_time: string | null
  dock: string | null
  commodity: string | null
  weight: string | null
  /** Loaded miles, for per-mile pay */
  loaded_miles?: number | null
  /** Needs a new driver: Breakdown, Driver unavailable, Other */
  trouble?: 'Breakdown' | 'Driver unavailable' | 'Other' | null
  trouble_note?: string | null
  trouble_at?: string | null
  /** Where the truck is when the freight is already on it */
  trouble_location?: string | null
  status: LoadStatus
  created_at: string
  originals_received_at: string | null
  originals_received_by: string | null
}

export interface Driver {
  id: string
  org_id: string
  profile_id: string | null
  dispatcher_id: string
  name: string
  phone: string | null
  email: string | null
  truck: string | null
  trailer: string | null
  cdl: string | null
  cdl_state: string | null
  cdl_expires: string | null
  medical_expires: string | null
  status: 'Active' | 'Inactive'
  notes: string | null
}

export const DOC_TYPES = ['RC', 'BOL', 'POD', 'Other'] as const
export type DocType = (typeof DOC_TYPES)[number] | 'Invoice'
export const DOC_LABEL: Record<DocType, string> = {
  Invoice: 'Invoice',
  RC: 'Rate confirmation',
  BOL: 'Bill of lading (BOL)',
  POD: 'Proof of delivery (POD)',
  Other: 'Other',
}

export interface LoadDoc {
  id: string
  org_id: string
  load_id: string
  doc_type: DocType
  filename: string
  storage_path: string
  uploaded_by: string | null
  created_at: string
}

export const REQUEST_TYPES = ['Detention', 'Layover', 'Lumper', 'Other'] as const
export type RequestType = (typeof REQUEST_TYPES)[number]

export interface DriverRequest {
  id: string
  org_id: string
  load_id: string
  type: RequestType
  note: string | null
  status: 'Pending' | 'Seen'
  by_driver: string | null
  created_at: string
}

export interface EmailMessage {
  id: string
  org_id: string
  load_id: string
  direction: 'out' | 'in'
  from_addr: string | null
  to_addr: string | null
  cc_owner: boolean
  subject: string | null
  body: string | null
  attachments: string[]
  is_read: boolean
  sent_by: string | null
  at: string
}

export interface StatusHistory {
  id: number
  load_id: string
  status: LoadStatus
  changed_by: string | null
  on_behalf_of_driver: string | null
  at: string
}

export interface Chat {
  id: string
  org_id: string
  name: string
  created_by: string | null
}

export interface ChatMessage {
  id: number
  chat_id: string
  sender: string
  body: string
  at: string
}

export interface ClockEntry {
  id: string
  org_id: string
  profile_id: string
  in_at: string
  in_lat: number | null
  in_lng: number | null
  in_label: string | null
  out_at: string | null
  out_lat: number | null
  out_lng: number | null
  out_label: string | null
}

export interface ClockEditRequest {
  id: string
  org_id: string
  entry_id: string
  requested_by: string
  new_in_at: string | null
  new_out_at: string | null
  reason: string
  status: 'Pending' | 'Approved' | 'Denied'
  decided_by: string | null
  decided_at: string | null
  decision_note: string | null
  created_at: string
}

export interface AccessGrant {
  id: string
  org_id: string
  requester: string
  target: string
  status: 'Pending' | 'Approved' | 'Denied' | 'Revoked'
  created_at: string
}

export interface AuditEntry {
  id: number
  org_id: string
  actor: string | null
  on_behalf_of_driver: string | null
  action: string
  at: string
}

export const NOTIFY_EVENTS = [
  ['request', 'Accessory request from a driver'],
  ['document', 'Document uploaded'],
  ['delivered', 'Load delivered (Empty)'],
  ['status', 'Any load status change'],
] as const

export interface OrgSettings {
  org_id: string
  cc_owner: boolean
  inbox_email: string | null
  notify_events: string[]
}

export const TIME_OFF_KINDS = ['Home time', 'Vacation', 'Sick', 'Other'] as const
export type TimeOffKind = (typeof TIME_OFF_KINDS)[number]

export interface DriverTimeOff {
  id: string
  org_id: string
  driver_id: string
  start_date: string
  end_date: string
  kind: TimeOffKind
  note: string | null
  created_by: string | null
  created_at: string
}

export const COMPLIANCE_KINDS = ['Plates (IRP)', 'Registration', 'Insurance', 'Annual inspection', 'IFTA', 'Permit', 'Other'] as const
export type ComplianceKind = (typeof COMPLIANCE_KINDS)[number]
export interface ComplianceItem {
  id: string
  org_id: string
  kind: ComplianceKind
  unit: string
  expires_on: string
  notes: string | null
  created_by: string | null
  created_at: string
}

export interface InvoiceSettings {
  org_id: string
  company_name: string | null
  address: string | null
  phone: string | null
  email: string | null
  mc_dot: string | null
  logo: string | null
  terms_days: number
  prefix: string
  next_number: number
  remit_to: string | null
  notes: string | null
  layout: 'classic' | 'modern' | 'route' | 'simple'
  factor_name: string | null
  factor_email: string | null
  next_bos_number: number
  /** Factoring fee % taken by the factor (default for new bills of sale) */
  factor_fee_pct: number
  /** Escrow / reserve % the factor holds back */
  escrow_pct: number
  /** Next pay period (settlement run) number */
  next_run_number?: number
  /** Ways the factor sends the money and their flat fee; the first is the default */
  disbursements: { name: string; fee: number }[]
}
export interface BillOfSale {
  id: string
  org_id: string
  number: string
  factor_name: string
  invoice_count: number
  total: number
  status: 'Pending' | 'Paid' | 'Void'
  paid_at: string | null
  notes: string | null
  reference: string | null
  disbursement: string | null
  flat_fee: number
  fee_pct: number
  escrow_pct: number
  fee_amount: number
  escrow_amount: number
  /** Expected deposit: total - flat fee - factoring fee - escrow */
  net_amount: number
  created_by: string | null
  created_at: string
}
export interface InvoiceLine {
  description: string
  amount: number
}
export type InvoiceStatus = 'Draft' | 'Sent' | 'Paid' | 'Void'
export interface Invoice {
  id: string
  org_id: string
  load_id: string
  number: string
  status: InvoiceStatus
  bill_to_name: string | null
  bill_to_email: string | null
  bill_to_address: string | null
  issue_date: string
  due_date: string
  lines: InvoiceLine[]
  total: number
  notes: string | null
  sent_at: string | null
  paid_at: string | null
  voided_at: string | null
  bill_of_sale_id: string | null
  /** Note on this load within its bill of sale */
  bos_note?: string | null
  /** Why it came off a bill of sale, e.g. "Held by factoring company (BOS-1001)" */
  factor_note?: string | null
  created_by: string | null
  created_at: string
}

export type PayType = 'percent' | 'per_mile' | 'flat'
export const PAY_TYPES: { id: PayType; label: string; unit: string }[] = [
  { id: 'percent', label: 'Percent of load rate', unit: '%' },
  { id: 'per_mile', label: 'Per mile', unit: '$/mile' },
  { id: 'flat', label: 'Flat per load', unit: '$/load' },
]

export interface DriverPay {
  driver_id: string
  org_id: string
  pay_type: PayType
  pay_rate: number
  /** Deductions for every settlement; auto=false means add with one click instead */
  recurring: { description: string; amount: number; auto?: boolean; share?: number }[]
  /** Owner-operator: paid as the truck (truck net pay) */
  owner_operator: boolean
  /** Hired driver on someone else's truck: that owner gets an owner statement */
  truck_owner_name?: string | null
  truck_owner_email?: string | null
  /** Per-mile pay also covers deadhead miles (no longer used) */
  pay_deadhead: boolean
  /** Dispatch fee taken off the load rate before percent pay */
  dispatch_fee_pct: number
  /** Dispatcher's commission, % of the load rate (office only) */
  dispatcher_commission_pct: number
  /** Driver is paid this many days after the pay period ends (0 = not set) */
  pay_terms_days: number
  /** Show each load's rate on the driver's statement */
  show_rate: boolean
  updated_by: string | null
  updated_at: string
}

export interface SettlementLine {
  kind: 'load' | 'add' | 'deduct'
  load_id?: string
  description: string
  /** Loaded miles */
  miles?: number | null
  /** Deadhead (empty) miles */
  dh_miles?: number | null
  /** Load rate (gross before fees); only when shown to the driver */
  rate?: number | null
  pickup_date?: string | null
  delivery_date?: string | null
  /** Shared expense: the full expense; `amount` is the driver's part */
  total?: number | null
  /** Shared expense: the driver's % of `total` (the truck pays the rest) */
  share?: number | null
  /** Additional pay line that is a reimbursement (non-taxable), e.g. lumper paid by the driver */
  nontaxable?: boolean
  /** Date of an additional pay, reimbursement or deduction line */
  date?: string | null
  note?: string | null
  amount: number
}

export type SettlementStatus = 'Draft' | 'Issued' | 'Paid' | 'Void'
export const PAY_METHODS = ['ACH', 'Zelle', 'Wire', 'Check', 'Cash', 'Other'] as const
export type PayMethod = (typeof PAY_METHODS)[number]

export interface Settlement {
  id: string
  org_id: string
  driver_id: string
  number: string
  period_start: string
  period_end: string
  status: SettlementStatus
  pay_type: PayType
  pay_rate: number
  pay_deadhead: boolean
  dispatch_fee_pct: number
  pay_due: string | null
  truck: string | null
  run_id: string | null
  emailed_at?: string | null
  emailed_to?: string | null
  owner_emailed_at?: string | null
  owner_emailed_to?: string | null
  /** How the driver was paid (ACH by default) */
  pay_method?: PayMethod
  /** Paid so far; equals net when paid in full */
  amount_paid?: number | null
  paid_on?: string | null
  lines: SettlementLine[]
  gross: number
  deductions: number
  net: number
  notes: string | null
  issued_at: string | null
  paid_at: string | null
  created_by: string | null
  created_at: string
}

export interface SettlementRun {
  id: string
  org_id: string
  number: number
  period_start: string
  period_end: string
  status: 'Open' | 'Posted'
  notes: string | null
  posted_at: string | null
  posted_by: string | null
  created_by: string | null
  created_at: string
}

export const EXPENSE_CATEGORIES = [
  'Insurance',
  'Fuel',
  'Truck payment',
  'Trailer rental',
  'Repairs & maintenance',
  'Tires',
  'ELD & software',
  'Permits & licenses',
  'Tolls & scales',
  'Office payroll',
  'Office & rent',
  'Bank & factoring fees',
  'Taxes',
  'Other',
] as const
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number]
export interface CompanyExpense {
  id: string
  org_id: string
  spent_on: string
  category: ExpenseCategory
  description: string | null
  vendor: string | null
  amount: number
  /** Truck number, to count it against that truck */
  truck: string | null
  /** Repeats every month from spent_on until ends_on */
  monthly: boolean
  ends_on: string | null
  created_by: string | null
  created_at: string
}
