const MESSAGES: Array<[RegExp, string | ((m: RegExpExecArray) => string)]> = [
  [/returned no connections/i, "LinkedIn ما رجّع أشخاص، فما تحدّثت القائمة."],
  [/stopped connections after/i, "وقف سحب الأشخاص عند الحد الآمن. اعمل مزامنة مرة ثانية ليكمل."],
  [/current companies were not fully read/i, "ما انقرت كل الشركات الحالية. الأشخاص انحفظوا عادي."],
  [/current companies could not be read for (\d+)/i, (m) => `ما قدرت أقرأ الشركة الحالية لـ ${m[1]} شخص.`],
  [/stopped at (\d+) conversations/i, (m) => `وقف السحب عند ${m[1]} محادثة.`],
  [/stopped returning older conversations/i, "LinkedIn وقف يرجّع المحادثات القديمة، فممكن ناقص محادثات قديمة."],
  [/(\d+) conversations could not be read/i, (m) => `في ${m[1]} محادثة ما انقرت كاملة.`],
  [/message history was not read/i, "ما انقرت الرسائل. افتح linkedin.com/messaging مرة بهاد المتصفح وارجع اعمل مزامنة."],
  [/only the latest message of each conversation/i, "انقرت آخر رسالة بس من كل محادثة. افتح أي محادثة على linkedin.com/messaging وارجع اعمل مزامنة."],
  [/messages were not fully read/i, "ما انقرت كل الرسائل. الأشخاص انحفظوا عادي، والمزامنة الجاية بتكمل الناقص."],
  [/already taken by another page/i, "صفحة ثانية من الأداة أخذت نتيجة المزامنة. حدّث هاي الصفحة."],
  [/no access to linkedin/i, "الإضافة مش مسموح لها تفتح linkedin.com. فعّل الإذن من إعدادات الإضافة بالمتصفح وجرّب مرة ثانية."],
  [/refused this send/i, "LinkedIn رفض الإرسال، فوقفت القائمة. جرّب تبعت بإيدك من linkedin.com قبل ما ترجع تستخدمها."],
  [/already sent to this person/i, "هاي الرسالة أو الدعوة انبعتت لهالشخص خلال آخر أسبوع، فما بعتها مرة ثانية."],
  [/did not accept the posts request/i, "LinkedIn ما قبل طلب قراءة المنشورات. جرّب بعد شوي."],
  [/no posts were found/i, "ما لقيت منشورات بحسابك."],
  [/stopped after (\d+) pages/i, (m) => `وقفت القراءة بعد ${m[1]} صفحة.`],
  [/today's safe limit/i, "وصلت الحد الآمن لليوم. الباقي بضل بالقائمة لبكرا."],
  [/this week's safe limit/i, "وصلت الحد الآمن لهالأسبوع. الباقي بضل بالقائمة للأسبوع الجاي."],
  [/security check/i, "LinkedIn طلب تحقق أمني. افتح linkedin.com وكمّل التحقق، وما تبعت إشي لمدة يوم."],
  [/too many requests/i, "LinkedIn بيقول في طلبات كثير. استنى يوم قبل ما تبعت مرة ثانية."],
  [/not signed in/i, "مش مسجّل دخول على LinkedIn بهاد المتصفح. سجّل دخول وجرّب مرة ثانية."],
  [/did not confirm this send/i, "LinkedIn ما أكّد الإرسال، فممكن تكون وصلت. تأكد على LinkedIn قبل ما تبعت مرة ثانية."],
  [/stopped by you/i, "وقفتها إنت."],
  [/people search/i, "افتح صفحة بحث أشخاص على LinkedIn بهاد المتصفح أول."],
  [/send list is still running/i, "في قائمة إرسال لسا شغّالة. وقّفها أول."],
  [/already running|already being read/i, "في مزامنة شغّالة هلأ. استنى لتخلص."],
  [/extension (is not installed|did not answer|context invalidated)|not installed in this browser|receiving end does not exist|message port closed/i, "الإضافة مش مركّبة أو مش شغّالة. نزّلها من صفحة البيانات."],
  [/not allowed to use the extension/i, "هالصفحة مش مسموح لها تحكي مع الإضافة."],
  [/unknown request/i, "نسخة الإضافة عندك قديمة. نزّل النسخة الجديدة من صفحة البيانات."],
  [/nothing valid to send/i, "ما في إشي صالح للإرسال بالقائمة."],
  [/could not find this person/i, "ما لقيت هالشخص على LinkedIn."],
  [/member id|own linkedin profile/i, "ما قدرت أقرأ حسابك على LinkedIn. افتح linkedin.com مرة بهاد المتصفح وجرّب مرة ثانية."],
  [/activity page/i, "LinkedIn ما فتح صفحة نشاطك، فما قدرت أقرأ المنشورات. افتح صفحة Activity ببروفايلك مرة وجرّب مرة ثانية."],
  [/could not open a linkedin tab|linkedin tab did not answer|no tab with id/i, "ما قدرت أفتح LinkedIn بالمتصفح. تأكد إنك مسجّل دخول وجرّب مرة ثانية."],
  [/endpoints did not answer/i, "LinkedIn ما رد على طلبات المزامنة. ممكن يكون غيّر طريقة عمله، جرّب بعد شوي."],
  [/linkedin answered (\d+)/i, (m) => `LinkedIn رد بخطأ (${m[1]}). جرّب بعد شوي.`],
  [/no work history/i, "LinkedIn ما رجّع شركات هالأشخاص. جرّب المزامنة بعد شوي."],
  [/no conversation with this contact/i, "ما في محادثة مع هالشخص."],
  [/no connections\.csv found/i, "ما لقيت Connections.csv. ارفع ملف الـ zip كامل أو ملف Connections.csv."],
  [/does not look like a linkedin connections\.csv/i, "هاد الملف مش Connections.csv من LinkedIn (ما فيه عمود First Name و Last Name)."],
  [/saved by a newer version/i, "ملف الحفظ هاد من نسخة أحدث من الأداة. حدّث الصفحة وجرّب مرة ثانية."],
  [/not a saved state of this tool/i, "هاد الـ zip مش ملف حفظ من هالأداة."],
  [/pdf needs at least one page/i, "الـ PDF لازم يكون فيه صفحة وحدة عالأقل."],
  [/image model returned no image/i, "موديل الصور ما رجّع صورة. جرّب مرة ثانية."],
  [/model returned (an )?(empty|no) /i, "الموديل رجّع نتيجة فاضية. جرّب مرة ثانية."],
  [/did not return valid json/i, "الموديل رجّع رد مش مفهوم. جرّب مرة ثانية."],
  [/missing scopes|insufficient permissions/i, "مفتاح OpenAI ما عنده صلاحية لهاد الطلب. من إعدادات المفتاح على platform.openai.com فعّل صلاحية الموديلات (Model capabilities)."],
  [/maximum context length|context_length|input tokens exceed/i, "النص المبعوث للموديل طويل كثير. قصّره وجرّب مرة ثانية."],
  [/country, region, or territory not supported/i, "OpenAI مش متاحة من البلد أو الشبكة اللي إنت عليها هلأ."],
  [/invalid api key/i, "مفتاح OpenAI غلط أو انلغى. حط مفتاح جديد من صفحة الذكاء الاصطناعي."],
  [/rate limit or quota/i, "OpenAI طلب نخفف الطلبات. استنى دقيقة وجرّب مرة ثانية."],
  [/openai error (\d+)/i, (m) => `صار خطأ من OpenAI (رمز ${m[1]}). جرّب بعد شوي.`],
  [/quotaexceeded|quota.*exceeded/i, "المساحة المتاحة بالمتصفح خلصت. نزّل ملف حفظ وامسح الصور القديمة."],
  [/indexeddb|backing store/i, "المتصفح ما قدر يفتح مكان الحفظ. تأكد إنه في مساحة فاضية عالجهاز وإنك مش بوضع التصفح الخاص، وجرّب مرة ثانية."],
  [/did not accept the messages request/i, "LinkedIn ما قبل طلب قراءة الرسائل. جرّب بعد شوي."],
  [/state file is damaged/i, "ملف الحفظ هاد خربان وما قدرت أقرأه. بياناتك الحالية ما تغيّرت. جرّب ملف حفظ ثاني."],
  [/invalid zip data|unexpected eof/i, "ملف الـ zip خربان أو ما اكتمل تنزيله. نزّله مرة ثانية وجرّب."],
  [/background task (crashed|failed)/i, "ما قدرت أكمّل تجهيز الملف. جرّب مرة ثانية."],
  [/failed to fetch|networkerror|load failed/i, "ما في اتصال بالإنترنت أو الخدمة مش متاحة هلأ. جرّب مرة ثانية."],
];

const ARABIC = /[\u0600-\u06ff]/;

export function arabicError(message: string): string {
  for (const [re, text] of MESSAGES) {
    const match = re.exec(message);
    if (match) return typeof text === "string" ? text : text(match);
  }
  return !message || ARABIC.test(message) ? message : `صار خطأ غير متوقع. جرّب مرة ثانية. (${message})`;
}

export function errorText(error: unknown): string {
  if (error instanceof DOMException && error.name === "AbortError") return "وقّفت الشغل. اللي خلص قبل الإيقاف انحفظ.";
  if (error instanceof DOMException && error.name === "QuotaExceededError") return arabicError("QuotaExceeded");
  return arabicError(error instanceof Error ? error.message : String(error));
}
