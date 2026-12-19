# שיחה עם חיים — שלוחה 6 (ימות המשיח)

שלוחה 6 מפנה לנקודת הקצה `/chaim` בשרת הקיים (`yv-work` ב-Render).
השיחה עובדת בתורות: חיים מברך, המערכת מקליטה את המתקשר, השרת מתמלל
(Deepgram), מייצר תשובה קצרה בעברית (Gemini), והמערכת מקריאה אותה וחוזרת
לשלוחה 6 לתור הבא. אמירת "להתראות" מסיימת את השיחה.

## הגדרת השלוחה (ext.ini של שלוחה 6)

```ini
type=api
title=שיחה עם חיים
api_link=https://yv-work.onrender.com/chaim?secret=<BOT_WEBHOOK_SECRET>
api_phone_send=yes
api_url_post=yes
api_add_0=SHL=6
api_log=no
```

הערך של `secret` הוא אותו `BOT_WEBHOOK_SECRET` שכבר מוגדר ב-Render
וכבר נמצא בקישור של שלוחה 1. לא לשתף את הקישור המלא עם הסוד.

## משתני סביבה ב-Render

כבר קיימים בשרת ולא צריך להוסיף: `BOT_WEBHOOK_SECRET`, `YM_API_TOKEN`,
`DEEPGRAM_API_KEY`, `GEMINI_API_KEYS`.

אופציונלי:

- `CHAIM_ALLOWED_PHONES` — רשימת מספרים מורשים מופרדת בפסיקים.
  אם לא מוגדר, כל מתקשר יכול לדבר עם חיים (עם הגבלת קצב).
- `CHAIM_GEMINI_MODEL` — מודל אחר מהברירת מחדל.

## הפעלה

1. למזג את ה-PR ולתת ל-Render לפרוס (או Deploy ידני).
2. לבדוק `https://yv-work.onrender.com/live` מחזיר `{"ok":true}`.
3. להגדיר את שלוחה 6 לפי ה-ext.ini למעלה.
   שים לב: שלוחה 6 היא כיום שלוחת השמעה (playfile) עם קובץ שמע אחד —
   ההגדרה מחליפה את הייעוד שלה.
4. להתקשר למערכת, להקיש 6, ולדבר אחרי הברכה.
