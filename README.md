# LEB2 → Notion Student Planner

ส่วนขยาย Chrome สำหรับเลือกงานจาก LEB2 ตามเทอมและรายวิชา แล้วนำเข้า Notion พร้อมกำหนดส่ง รายละเอียด และลิงก์ไฟล์แนบ

## เริ่มใช้งาน

1. ดาวน์โหลดหรือโคลนโปรเจกต์นี้
2. เปิด `chrome://extensions/` แล้วเปิด **Developer mode**
3. เลือก **Load unpacked** แล้วเลือกโฟลเดอร์ [leb2-notion-sync](./leb2-notion-sync/) ที่มีไฟล์ `manifest.json`
4. เปิดหน้า Class ใน LEB2 เลือกเทอม แล้วกด **Notion** หรือ **Alt+A** เพื่อสแกนงาน
5. ตั้งค่า Notion ด้วย Integration token และ Data Source ID ของคุณ ตรวจรายการที่เลือกแล้วจึงกดนำเข้า

ดู [คู่มือเตรียมฐานข้อมูลและวิธีใช้](./leb2-notion-sync/README.md) ก่อนนำเข้าครั้งแรก

## ทดลองและทดสอบ

เปิด [preview.html](./preview.html) ในเบราว์เซอร์หลังดาวน์โหลดเพื่อทดลองด้วยข้อมูลจำลอง โดยไม่ส่งงานเข้า Notion จริง

รันชุดทดสอบจากโฟลเดอร์หลักของโปรเจกต์

```sh
node --test leb2-notion-sync/tests/import.test.cjs
```
