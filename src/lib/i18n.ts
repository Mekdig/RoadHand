export const LANGS = [
  ['en', 'English'],
  ['am', 'አማርኛ'],
  ['es', 'Español'],
  ['ar', 'العربية'],
] as const
export type Lang = (typeof LANGS)[number][0]

const en = {
  profile: 'My profile', pf_name: 'Full name', pf_phone: 'Phone', pf_email: 'Email', pf_role: 'Role', pf_carrier: 'Carrier',
  pf_save: 'Save changes', pf_saved: 'Saved.', pf_change_email: 'Change email', pf_new_email: 'New email address',
  pf_send_link: 'Send confirmation link', pf_pending: 'Waiting for confirmation:',
  pf_email_sent: 'Check your inbox. We sent confirmation links to your current and new email. Your email changes once you confirm.',
  password: 'Password', pw_title: 'Change password', pw_current: 'Current password', pw_new: 'New password',
  pw_confirm: 'Confirm new password', pw_mismatch: 'The two new passwords do not match.', pw_short: 'Use at least 8 characters.',
  pw_wrong: 'Your current password is not correct.', pw_save: 'Save new password', pw_done: 'Your password was changed.', pw_cancel: 'Cancel',
  load: 'Load', docs: 'Documents', requests: 'Requests', chat: 'Chat',
  pay: 'Pay', pay_none: 'No pay statements yet.', pay_net: 'Net pay', pay_gross: 'Gross', pay_ded: 'Deductions', pay_pdf: 'Download PDF', pay_paid: 'Paid', pay_issued: 'Not paid yet', pay_loads: 'loads', pay_ytd: 'Year to date net pay',
  noload: 'No active load assigned.', pickup: 'Pickup', delivery: 'Delivery', dock: 'Dock instructions',
  nav: 'Navigate', done: 'All steps complete', upcoming: 'Coming up',
  scan: 'Scan document', upload: 'Upload a file', doctype: 'Document type',
  photos: 'Take a photo of each page', pages: 'pages selected', makepdf: 'Save as PDF',
  reason: 'Reason / details', send: 'Send', signout: 'Sign out', typemsg: 'Type a message',
  lang: 'Language', newreq: 'New request', nodocs: 'No documents yet', norq: 'No requests yet',
  nochat: 'No chats yet', hi: 'Hello', saving: 'Saving…', saved: 'Saved', sent: 'Request sent',
  forload: 'For load', error: 'Something went wrong. Please try again.',
  st_Dispatched: 'Dispatched', st_AtPickup: 'At Pickup', st_Loaded: 'Loaded', st_AtConsignee: 'At Consignee', st_Empty: 'Empty',
  ty_Detention: 'Detention', ty_Layover: 'Layover', ty_Lumper: 'Lumper', ty_Other: 'Other',
  rs_Pending: 'Pending', rs_Seen: 'Seen',
  go_Dispatched: 'Arrived at pickup', go_AtPickup: 'Loaded', go_Loaded: 'Arrived at consignee', go_AtConsignee: 'Empty',
  dt_BOL: 'Bill of lading (BOL)', dt_POD: 'Proof of delivery (POD)', dt_RC: 'Rate confirmation', dt_Other: 'Other',
}
type Dict = Record<keyof typeof en, string>

const am: Dict = {
  profile: 'የእኔ መገለጫ', pf_name: 'ሙሉ ስም', pf_phone: 'ስልክ', pf_email: 'ኢሜይል', pf_role: 'ሚና', pf_carrier: 'ኩባንያ',
  pf_save: 'ለውጦችን አስቀምጥ', pf_saved: 'ተቀምጧል።', pf_change_email: 'ኢሜይል ቀይር', pf_new_email: 'አዲስ ኢሜይል አድራሻ',
  pf_send_link: 'የማረጋገጫ ሊንክ ላክ', pf_pending: 'ማረጋገጫ በመጠባበቅ ላይ:',
  pf_email_sent: 'ኢሜይልዎን ይመልከቱ። ወደ አሁኑ እና አዲሱ ኢሜይልዎ የማረጋገጫ ሊንኮች ልከናል። ካረጋገጡ በኋላ ኢሜይልዎ ይቀየራል።',
  password: 'የይለፍ ቃል', pw_title: 'የይለፍ ቃል ቀይር', pw_current: 'አሁን ያለው የይለፍ ቃል', pw_new: 'አዲስ የይለፍ ቃል',
  pw_confirm: 'አዲሱን የይለፍ ቃል ያረጋግጡ', pw_mismatch: 'ሁለቱ አዲስ የይለፍ ቃሎች አይመሳሰሉም።', pw_short: 'ቢያንስ 8 ቁምፊዎች ይጠቀሙ።',
  pw_wrong: 'አሁን ያለው የይለፍ ቃል ትክክል አይደለም።', pw_save: 'አዲሱን የይለፍ ቃል አስቀምጥ', pw_done: 'የይለፍ ቃልዎ ተቀይሯል።', pw_cancel: 'ሰርዝ',
  load: 'ጭነት', docs: 'ሰነዶች', requests: 'ጥያቄዎች', chat: 'ውይይት',
  pay: 'ክፍያ', pay_none: 'ገና የክፍያ መግለጫ የለም።', pay_net: 'የተጣራ ክፍያ', pay_gross: 'ጠቅላላ', pay_ded: 'ተቀናሾች', pay_pdf: 'PDF አውርድ', pay_paid: 'ተከፍሏል', pay_issued: 'ገና አልተከፈለም', pay_loads: 'ጭነቶች', pay_ytd: 'ከዓመቱ መጀመሪያ እስካሁን የተጣራ ክፍያ',
  noload: 'የተመደበ ጭነት የለም።', pickup: 'መጫኛ', delivery: 'ማድረሻ', dock: 'የዶክ መመሪያ',
  nav: 'አቅጣጫ', done: 'ሁሉም ደረጃዎች ተጠናቀዋል', upcoming: 'የሚቀጥሉ ጭነቶች',
  scan: 'ሰነድ ስካን', upload: 'ፋይል ስቀል', doctype: 'የሰነድ አይነት',
  photos: 'የእያንዳንዱን ገጽ ፎቶ ያንሱ', pages: 'ገጾች ተመርጠዋል', makepdf: 'እንደ PDF አስቀምጥ',
  reason: 'ምክንያት / ዝርዝር', send: 'ላክ', signout: 'ውጣ', typemsg: 'መልእክት ይጻፉ',
  lang: 'ቋንቋ', newreq: 'አዲስ ጥያቄ', nodocs: 'ገና ሰነድ የለም', norq: 'ገና ጥያቄ የለም',
  nochat: 'ገና ውይይት የለም', hi: 'ሰላም', saving: 'በማስቀመጥ ላይ…', saved: 'ተቀምጧል', sent: 'ጥያቄው ተልኳል',
  forload: 'ለጭነት', error: 'ችግር ተፈጥሯል። እባክዎ እንደገና ይሞክሩ።',
  st_Dispatched: 'ተመድቧል', st_AtPickup: 'መጫኛ ላይ', st_Loaded: 'ተጭኗል', st_AtConsignee: 'ማድረሻ ላይ', st_Empty: 'ባዶ',
  ty_Detention: 'መዘግየት (Detention)', ty_Layover: 'ማደር (Layover)', ty_Lumper: 'ጫኝ (Lumper)', ty_Other: 'ሌላ',
  rs_Pending: 'በመጠባበቅ ላይ', rs_Seen: 'ታይቷል',
  go_Dispatched: 'መጫኛ ደርሻለሁ', go_AtPickup: 'ተጭኗል', go_Loaded: 'ማድረሻ ደርሻለሁ', go_AtConsignee: 'ባዶ ነው',
  dt_BOL: 'የጭነት ሰነድ (BOL)', dt_POD: 'የማድረስ ማረጋገጫ (POD)', dt_RC: 'የዋጋ ማረጋገጫ (RC)', dt_Other: 'ሌላ',
}

const es: Dict = {
  profile: 'Mi perfil', pf_name: 'Nombre completo', pf_phone: 'Teléfono', pf_email: 'Correo', pf_role: 'Rol', pf_carrier: 'Empresa',
  pf_save: 'Guardar cambios', pf_saved: 'Guardado.', pf_change_email: 'Cambiar correo', pf_new_email: 'Nuevo correo',
  pf_send_link: 'Enviar enlace de confirmación', pf_pending: 'Esperando confirmación:',
  pf_email_sent: 'Revisa tu correo. Enviamos enlaces de confirmación a tu correo actual y al nuevo. El cambio se aplica cuando confirmes.',
  password: 'Contraseña', pw_title: 'Cambiar contraseña', pw_current: 'Contraseña actual', pw_new: 'Nueva contraseña',
  pw_confirm: 'Confirma la nueva contraseña', pw_mismatch: 'Las dos contraseñas nuevas no coinciden.', pw_short: 'Usa al menos 8 caracteres.',
  pw_wrong: 'Tu contraseña actual no es correcta.', pw_save: 'Guardar nueva contraseña', pw_done: 'Tu contraseña fue cambiada.', pw_cancel: 'Cancelar',
  load: 'Carga', docs: 'Documentos', requests: 'Solicitudes', chat: 'Chat',
  pay: 'Pago', pay_none: 'Aún no hay estados de pago.', pay_net: 'Pago neto', pay_gross: 'Bruto', pay_ded: 'Deducciones', pay_pdf: 'Descargar PDF', pay_paid: 'Pagado', pay_issued: 'Pendiente de pago', pay_loads: 'cargas', pay_ytd: 'Pago neto del año',
  noload: 'No hay carga asignada.', pickup: 'Recogida', delivery: 'Entrega', dock: 'Instrucciones del muelle',
  nav: 'Navegar', done: 'Todos los pasos completos', upcoming: 'Próximas cargas',
  scan: 'Escanear documento', upload: 'Subir un archivo', doctype: 'Tipo de documento',
  photos: 'Toma una foto de cada página', pages: 'páginas seleccionadas', makepdf: 'Guardar como PDF',
  reason: 'Motivo / detalles', send: 'Enviar', signout: 'Salir', typemsg: 'Escribe un mensaje',
  lang: 'Idioma', newreq: 'Nueva solicitud', nodocs: 'Sin documentos', norq: 'Sin solicitudes',
  nochat: 'Sin chats', hi: 'Hola', saving: 'Guardando…', saved: 'Guardado', sent: 'Solicitud enviada',
  forload: 'Para la carga', error: 'Algo salió mal. Inténtalo de nuevo.',
  st_Dispatched: 'Despachado', st_AtPickup: 'En recogida', st_Loaded: 'Cargado', st_AtConsignee: 'En destino', st_Empty: 'Vacío',
  ty_Detention: 'Detención', ty_Layover: 'Pernocta', ty_Lumper: 'Descarga (Lumper)', ty_Other: 'Otro',
  rs_Pending: 'Pendiente', rs_Seen: 'Visto',
  go_Dispatched: 'Llegué a la recogida', go_AtPickup: 'Cargado', go_Loaded: 'Llegué al destino', go_AtConsignee: 'Vacío',
  dt_BOL: 'Conocimiento de embarque (BOL)', dt_POD: 'Prueba de entrega (POD)', dt_RC: 'Confirmación de tarifa', dt_Other: 'Otro',
}

const ar: Dict = {
  profile: 'ملفي الشخصي', pf_name: 'الاسم الكامل', pf_phone: 'الهاتف', pf_email: 'البريد الإلكتروني', pf_role: 'الدور', pf_carrier: 'الشركة',
  pf_save: 'حفظ التغييرات', pf_saved: 'تم الحفظ.', pf_change_email: 'تغيير البريد', pf_new_email: 'البريد الإلكتروني الجديد',
  pf_send_link: 'إرسال رابط التأكيد', pf_pending: 'بانتظار التأكيد:',
  pf_email_sent: 'تحقق من بريدك. أرسلنا روابط تأكيد إلى بريدك الحالي والجديد. يتغير بريدك بعد التأكيد.',
  password: 'كلمة المرور', pw_title: 'تغيير كلمة المرور', pw_current: 'كلمة المرور الحالية', pw_new: 'كلمة المرور الجديدة',
  pw_confirm: 'تأكيد كلمة المرور الجديدة', pw_mismatch: 'كلمتا المرور الجديدتان غير متطابقتين.', pw_short: 'استخدم 8 أحرف على الأقل.',
  pw_wrong: 'كلمة المرور الحالية غير صحيحة.', pw_save: 'حفظ كلمة المرور الجديدة', pw_done: 'تم تغيير كلمة المرور.', pw_cancel: 'إلغاء',
  load: 'الحمولة', docs: 'المستندات', requests: 'الطلبات', chat: 'المحادثة',
  pay: 'الأجر', pay_none: 'لا توجد كشوف أجر بعد.', pay_net: 'صافي الأجر', pay_gross: 'الإجمالي', pay_ded: 'الخصومات', pay_pdf: 'تنزيل PDF', pay_paid: 'مدفوع', pay_issued: 'لم يُدفع بعد', pay_loads: 'حمولات', pay_ytd: 'صافي الأجر منذ بداية العام',
  noload: 'لا توجد حمولة مخصصة.', pickup: 'الاستلام', delivery: 'التسليم', dock: 'تعليمات الرصيف',
  nav: 'التنقل', done: 'اكتملت جميع الخطوات', upcoming: 'الحمولات القادمة',
  scan: 'مسح مستند', upload: 'رفع ملف', doctype: 'نوع المستند',
  photos: 'التقط صورة لكل صفحة', pages: 'صفحات محددة', makepdf: 'حفظ كملف PDF',
  reason: 'السبب / التفاصيل', send: 'إرسال', signout: 'تسجيل الخروج', typemsg: 'اكتب رسالة',
  lang: 'اللغة', newreq: 'طلب جديد', nodocs: 'لا مستندات بعد', norq: 'لا طلبات بعد',
  nochat: 'لا محادثات بعد', hi: 'مرحباً', saving: 'جارٍ الحفظ…', saved: 'تم الحفظ', sent: 'تم إرسال الطلب',
  forload: 'للحمولة', error: 'حدث خطأ. يرجى المحاولة مرة أخرى.',
  st_Dispatched: 'تم الإرسال', st_AtPickup: 'عند الاستلام', st_Loaded: 'محمّل', st_AtConsignee: 'عند المستلم', st_Empty: 'فارغ',
  ty_Detention: 'تأخير (Detention)', ty_Layover: 'مبيت (Layover)', ty_Lumper: 'تحميل (Lumper)', ty_Other: 'أخرى',
  rs_Pending: 'قيد الانتظار', rs_Seen: 'تمت المشاهدة',
  go_Dispatched: 'وصلت إلى الاستلام', go_AtPickup: 'تم التحميل', go_Loaded: 'وصلت إلى المستلم', go_AtConsignee: 'فارغ',
  dt_BOL: 'بوليصة الشحن (BOL)', dt_POD: 'إثبات التسليم (POD)', dt_RC: 'تأكيد السعر', dt_Other: 'أخرى',
}

const DICTS: Record<Lang, Dict> = { en, am, es, ar }

export type TKey = keyof typeof en

export function translator(lang: string) {
  const d = DICTS[(lang as Lang) in DICTS ? (lang as Lang) : 'en']
  return (key: TKey | string) => (d as Record<string, string>)[key] ?? (en as Record<string, string>)[key] ?? key
}

/** "At Pickup" -> "AtPickup" for dictionary keys */
export const k = (s: string) => s.replace(/\s/g, '')
