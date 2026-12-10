# סדר פריסה

## 1. Supabase (פעם אחת)
פותחים SQL Editor ומריצים את כל הקובץ `supabase_setup.sql`.
אפשר להריץ אותו שוב בלי נזק.

## 2. מבנה הפרויקט
- `src/server.js` — נקודת הכניסה לשרת ול-Webhooks.
- `src/config/index.js` — הגדרות וטריגרים.
- `src/services/prompts.js` — פרומפטים.
- `src/services/supabase.js` — גישה למסד הנתונים.

## 3. GitHub
- מעלים את כל המאגר, כולל את תיקיית `src/`, `package.json`, `render.yaml`, `.gitignore` ו-`supabase_setup.sql`. אין להעלות רק את קובצי השורש.
- **לא** מעלים `cookies.txt`, `.env` או תיקיית `node_modules`.

## 4. Render: משתני סביבה
| שם | ערך |
|---|---|
| `BOT_WEBHOOK_SECRET` | נוצר אוטומטית. מעתיקים אותו מהמסך הזה |
| `YM_API_TOKEN` | טוקן ימות המשיח |
| `ADMIN_PHONE` | מספר המנהל, ספרות בלבד (חובה; אין ברירת מחדל) |
| `ADMIN_PASSWORD` | סיסמת מנהל, ספרות בלבד |
| `DEEPGRAM_API_KEY` | תמלול |
| `GEMINI_API_KEYS` | מפתחות Gemini מופרדים בפסיקים |
| `TAVILY_API_KEY` | מפתח חיפוש Tavily (מומלץ; חינמי עד 1,000 קרדיטים בחודש) |
| `SEARCH_PROVIDER` | `tavily` כברירת מחדל או `google` כדי להעדיף Google Grounding |
| `GEMINI_SEARCH_MODEL` | אופציונלי: מודל Gemini נפרד ל-Google Search Grounding |
| `GEMINI_FAST_MODEL` | אופציונלי: מודל מהיר (ברירת מחדל `gemini-3.5-flash-lite`) |
| `GEMINI_SMART_MODEL` | אופציונלי: מודל חכם (ברירת מחדל `gemini-3.5-flash`) |
| `OPENAI_API_KEYS` | אופציונלי |
| `OPENROUTER_API_KEYS` | אופציונלי |
| `SUPABASE_URL` | כתובת הפרויקט |
| `SUPABASE_SERVICE_ROLE_KEY` | מפתח service role. בשרת בלבד |
| `YOUTUBE_API_KEY` | לחיפוש שירים |
| `YTDLP_COOKIES_FILE` | `/etc/secrets/cookies.txt` (אופציונלי; Secret File של cookies) |
| `YTDLP_PROXY` | אופציונלי: כתובת Proxy ל-yt-dlp בלבד |
| `YTDLP_VERSION` | אופציונלי: נעילת גרסת yt-dlp בפורמט `YYYY.MM.DD` |

**Secret Files (רק אם משתמשים בעוגיות):** מוסיפים קובץ בשם `cookies.txt` ומגדירים `YTDLP_COOKIES_FILE=/etc/secrets/cookies.txt`. אין להכניס cookies ל-Git או למשתני לוג. אם לא הוגדר קובץ, yt-dlp עובד ללא cookies.

## 5. Render: פריסה
Deploy ואז בודקים בלוג, לפי הסדר:
- `🔐 [Secrets]` מציג את `cookies.txt` אם הוגדר
- `⬇️ [yt-dlp] גרסה עדכנית הותקנה`
- `🚀 Server running on port`

## 6. ימות המשיח — אימות Webhook
ברירת המחדל שומרת תאימות לשלוחות הקיימות:
`https://<שם-השירות>.onrender.com/?secret=<BOT_WEBHOOK_SECRET>`

**חשוב:** ב-`ext.ini` של שלוחת ה-API יש להגדיר `api_log=no` כדי שימות המשיח לא תשמור את פרמטרי הבקשה בלוג השלוחה. יש להתייחס לכתובת עם הסוד כאל סיסמה ולא להעביר אותה לאחרים.

השרת מעדיף כותרת `x-webhook-secret`. אם ממשק/סוג השלוחה שלך מאפשר לשלוח כותרות HTTP מותאמות, שלח בה את `BOT_WEBHOOK_SECRET`, הסר את `?secret=...` מהכתובת, והגדר ב-Render:
`WEBHOOK_QUERY_SECRET_ENABLED=false`

אם שלוחת ימות המשיח שלך אינה מאפשרת כותרת מותאמת, השאר את `WEBHOOK_QUERY_SECRET_ENABLED` לא מוגדר (תאימות לאחור). במקרה כזה הסוד עדיין עובר בכתובת, ולכן חובה להגדיר `api_log=no`, להגביל גישה להגדרות השלוחה ולסובב את הסוד אם נחשף. בלי כותרת תקינה או סוד query מורשה, השרת מחזיר 403.

## 7. בדיקות אחרי הפריסה
1. `https://<שם-השירות>.onrender.com/health` מחזיר `ok`.
2. שיחה ראשונה: מופיעה שאלת ההסכמה. אומרים `כן`.
3. שאלה רגילה, מזג אוויר (`מה מזג האוויר בחיפה`), ופקודת מנהל (`כנס למצב מנהל` ואז הסיסמה).
4. שיר: `תשמיע לי את השיר ...` ובדיקת השורות `🔎 [YouTube]` ו-`📥 [Song]`.
5. תרגול: `תתרגל איתי אנגלית`.

## לפני הפריסה
אם הסודות של Supabase, סיסמת המנהל או מפתחות AI היו בקוד הישן ב-Git, סובבים אותם לפני הפריסה.


## Memory and operational telemetry
After deploying the updated code, run the complete `supabase_setup.sql` again in the Supabase SQL Editor. It is idempotent and adds `memory_facts` and `telemetry_events`.
The server requires `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`. The legacy `SUPABASE_KEY` fallback is intentionally unsupported: publishable/anon keys must never be used for server-side access. If the service-role key is missing or a ban-list lookup fails, caller access is denied. Re-run `supabase_setup.sql` to revoke table and sequence access from `anon` and `authenticated`, while granting it to `service_role`.
Structured memory is keyed only by the normalized caller phone number supplied by Yemot. After consent, the service stores explicit profile facts and response-style preferences, retrieves compact relevant facts, and stores a concise latest-topic summary for future greetings. No voice identity or speaker biometrics are used.\n\nPersonal tasks are stored in `user_tasks`, scoped to the caller phone number. Callers can say `תזכיר לי ...`, `מה המשימות שלי`, or `סיימתי את המשימה ...`; due tasks can be raised proactively in a later call, with repeat prompts throttled. The existing `language_progress` table continues to store English-learning level, mistakes, session count, and lesson index. The Action Mode currently executes only deterministic, allow-listed task operations; AI-generated text cannot directly execute arbitrary server actions.
In administrator mode, say "דוח תפעולי" or "ניטור" for the previous 24 hours. `/health` checks the database and reports configuration presence without exposing secrets.

## שדרוג הורדת שירים
- yt-dlp משתמש תחילה בברירות המחדל העדכניות שלו; אין יותר ארבעה ניסיונות סדרתיים עם לקוחות Android/iOS/TV.
- במקרה הצורך מתבצע ניסיון fallback יחיד עם `web_safari`.
- תוצאות חיפוש נשמרות בזיכרון התהליך ל-15 דקות (עד 200 שאילתות).
- קובצי אודיו מקוריים נשמרים במטמון זמני של Render עד שעתיים, עד 120MB בסך הכול. המטמון אינו מובטח להישמר אחרי פריסה או אתחול.
- בקשות מקבילות לאותו סרטון משתפות את תהליך ההורדה וההעלאה כאשר ניתן.
- לפני הורדה נבדקת תיקיית ימות המשיח; אם `song_<YouTube-ID>.wav` כבר קיים, הוא מושמע בלי הורדה או העלאה מחדש. אותו שם קובץ משותף בין מתקשרים.
- חיפוש אמן שתומלל בעברית מנסה גם איות לטיני (למשל `זושה` ו-`Zusha`). המלצות אקראיות בוחרות מתוך כמה תוצאות ומנסות להימנע מחזרה על שירים אחרונים.
- בלוגים מופיעים זמני חיפוש, הורדה, המרה, העלאה וזמן כולל תחת `[Song Timing]`.
- פורמט ההעלאה לימות המשיח נשאר WAV, ערוץ מונו, 8kHz, PCM 16-bit.


## חיפוש אינטרנטי
- מנוע ברירת המחדל הוא Tavily. מגדירים ב-Render את `TAVILY_API_KEY`; אין צורך בחבילת npm נוספת.
- Tavily מחזיר עד 5 תוצאות, והשרת מעביר את הכותרות, הקישורים והתוכן ל-Gemini כדי לנסח תשובה מבוססת מקורות.
- Google Search Grounding נשאר נתמך. מגדירים `SEARCH_PROVIDER=google` כדי לנסות אותו ראשון; אם הוא נכשל, השרת עובר ל-Tavily. בברירת המחדל Tavily קודם, ו-Google הוא גיבוי.
- אם שני מנועי החיפוש נכשלים, המערכת מודיעה שלא הצליחה לאמת מידע עדכני במקום להציג תשובה כאילו בוצע חיפוש.
- זיהוי החיפוש כולל בקשות מפורשות וגם שילוב של ביטוי זמן (למשל "עכשיו", "היום", "לאחרונה") עם נושא עדכני כגון ספורט, חדשות, גרסאות ומחירים.
- מסלול Tavily החינמי כולל 1,000 קרדיטים בחודש וללא כרטיס אשראי לפי תנאי המסלול הנוכחיים. יש לעקוב אחרי השימוש בלוח הבקרה של Tavily.


## אבטחה ותפעול
- נדרשת Node.js 24.
- אימות Webhook מתבצע לפני ניתוח גוף הבקשה; הגוף מוגבל ל-256KB. כותרת `x-webhook-secret` מועדפת, וניתן לכבות אימות דרך query באמצעות `WEBHOOK_QUERY_SECRET_ENABLED=false` לאחר מעבר לכותרת.
- בקשות מאותו מספר טלפון מעובדות בתור סדרתי בתוך מופע השרת, עד 2 בקשות פעילות/ממתינות למתקשר; מתקשרים שונים ממשיכים במקביל. בקשה מעבר למגבלה מקבלת הודעת ניסיון חוזר.
- מספר מתקשר חסר או לא תקין נדחה; אין יותר סשן משותף בשם default_user.
- היסטוריית שיחות והמתנות להסכמה מוגבלות ל-10,000 רשומות עם תפוגה של 10/5 דקות; ניקוי הסשנים מתבצע מדי דקה, ללא timer נפרד לכל מתקשר.
- במחיקה עצמית נשמר תחילה סטטוס `withdrawal_pending`; אם המחיקה נקטעת, המערכת משלימה אותה בפנייה הבאה ולא מאפשרת לחדש הסכמה לפני סיום.
- `/live` בודק liveness ללא תלות במסד הנתונים; `/health` נשאר readiness עם בדיקת Supabase שנשמרת במטמון ל-10 שניות. בקשות health אינן נרשמות ב-telemetry.
- אם חסימה בעקבות שלוש הפרות אינה נשמרת ב-Supabase, המתקשר נחסם זמנית בתהליך הנוכחי ומוחזרת הודעה מפורשת שהחסימה הקבועה לא נשמרה.
- תשובת כן/לא להסכמה מזוהה גם אם מצב ההמתנה בזיכרון פג או שהשרת הופעל מחדש; כשל בקריאת סטטוס ההסכמה מ-Supabase אינו מפורש כהיעדר הסכמה.
- שמירת שיחה ל-`conversation_logs` ממתינה להשלמת בקשת Supabase לפני החזרת התשובה, וכשל כתיבה נרשם בלוג בצורה מפורשת.
- לוגים לא אמורים לכלול תמלולים, סיסמאות או מספרי מתקשרים.
- ללא Supabase, השירות חוסם שיחות רגילות ואינו מאפשר לעקוף בדיקת הסכמה או חסימות. אין מצב עבודה חלופי ששומר הסכמה בזיכרון בלבד.
- ההקלטה נשלחת ל-Deepgram לתמלול; לאחר הסכמה, טקסט השיחה עשוי להישלח לספק AI ולהישמר ב-Supabase.
