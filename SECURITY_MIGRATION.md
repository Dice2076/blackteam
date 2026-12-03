# 安全性升級說明（Issue #1、#2、#3 第 1 點）

本次更新修正三個問題：

1. **資料表任何人都可寫入（#1）**：原本 `blackteam_store` 的 RLS 規則允許匿名讀寫，任何人都能覆蓋或清空整份服事表。
2. **管理者密碼寫在前端（#2）**：密碼直接寫在 `index.html`，又同步存進雲端資料，且只在瀏覽器比對，形同公開。
3. **任何人都能替別人劃休（#3-1）**：訪客選任一名字即可修改劃休並直接寫回共用資料。

更新後：

- 服事表仍然**公開可讀**；只有在 `blackteam_admins` 名單中、並以 Supabase Auth 登入的帳號才能寫入。
- 管理者改用 **Email + 密碼**（Supabase Auth）登入，前端不再存放任何密碼。
- 義工的「劃休」與「支援認領」改為**送出申請**，由管理者在「團隊管理 → 待確認申請」核准或退回。

> ⚠️ 請依照下列順序操作。在第 1～3 步完成之前，部署新版 `index.html` 後管理者會暫時無法登入／寫入（這是預期行為）。

---

## 1. 執行資料庫遷移

1. 登入 Supabase 後台 → 選擇本專案 → **SQL Editor** → New query。
2. 把 `supabase/migrations/20261203000000_secure_rls.sql` 的全部內容貼上並執行（Run）。
3. 這份 SQL 會：
   - 在 `blackteam_store` 啟用 RLS，**刪除該表既有的所有 policy**（包含舊的 “Public access” 全開規則），改成「所有人可讀、僅管理者可寫」。
   - 建立 `blackteam_admins`（管理者名單）與 `is_blackteam_admin()` 函式。
   - 建立 `blackteam_requests`（義工申請佇列）：任何人只能新增「待確認」申請，只有管理者能查看、審核、刪除。
   - 把雲端資料中舊的管理者密碼欄位刪除。
4. 可重複執行，不會重複建立資料。

## 2. 建立管理者帳號（Supabase Auth）

1. **Authentication → Sign In / Providers**：
   - 關閉 **Allow new users to sign up**（停用公開註冊），避免陌生人自行註冊。
   - 確認 Email 登入（Email provider）為啟用。
2. **Authentication → Users → Add user → Create new user**：輸入管理者 Email 與一組**全新的強密碼**，勾選 *Auto Confirm User*。
3. 每位管理者重複上述步驟。

## 3. 把管理者加入 `blackteam_admins`

1. 在 **Authentication → Users** 點選該帳號，複製 **User UID**。
2. 在 SQL Editor 執行（替換成實際的 UID）：

   ```sql
   insert into public.blackteam_admins (user_id)
   values ('00000000-0000-0000-0000-000000000000')
   on conflict do nothing;
   ```

3. 移除管理者權限：

   ```sql
   delete from public.blackteam_admins where user_id = '00000000-0000-0000-0000-000000000000';
   ```

> 前端無法新增或修改 `blackteam_admins`，只能由後台 SQL 管理。

## 4. 舊管理者密碼視為已外洩

- 舊密碼曾公開在 GitHub 原始碼與雲端資料中，**請視為已外洩，不要再使用**，也不要拿來當作新 Supabase 帳號的密碼。
- 如果這組密碼曾用在其他服務，請一併更換。
- 舊版本仍存在於 Git 歷史紀錄中；更換密碼後即無風險，不需要改寫歷史。

## 5.（建議）更換 anon / publishable key

RLS 規則生效後，公開的 publishable key 本身不再能寫入資料。若想進一步確保舊金鑰不被濫用：

1. **Project Settings → API Keys**，建立新的 publishable key（或 rotate anon key）。
2. 修改 `index.html` 中的 `EMBEDDED_SB_KEY` 為新金鑰，部署到 GitHub Pages。
3. 確認網站正常後，再停用舊金鑰。

> 注意：`service_role` / secret key **絕對不能**放進 `index.html`。

## 6. 部署與測試

部署新版 `index.html` 到 GitHub Pages 後，請逐項確認：

| 測試項目 | 預期結果 |
| --- | --- |
| 未登入開啟網站 | 可正常看到服事總表、與我有關、行事曆連結、截圖 |
| 未登入在「義工劃休」點日期 | 顯示「已送出申請，待管理者確認」，格子顯示「待管理者確認」 |
| 未登入點「+ 支援」 | 同上，顯示「待確認」 |
| 截止後的劃休場次 | 按鈕停用，無法送出申請 |
| 以非管理者帳號登入 | 顯示「此帳號沒有管理者權限」並自動登出 |
| 以管理者帳號登入 | 出現排班工具；「團隊管理」顯示待確認申請與數量徽章 |
| 管理者按「核准」 | 班表／劃休更新並同步給所有人；申請從列表消失 |
| 管理者按「退回」 | 申請從列表消失，班表不變 |
| 重新整理頁面 | 管理者維持登入狀態；按「管理者已登入 (登出)」可登出 |

也可以在 SQL Editor 驗證匿名使用者無法寫入（應回報 RLS 錯誤或 0 筆更新）：

```sql
begin;
set local role anon;
update public.blackteam_store set payload = '{}'::jsonb where id = 'main';  -- 預期：UPDATE 0 或 permission denied
select count(*) from public.blackteam_requests;                              -- 預期：permission denied
rollback;
```

## 7. 其他注意事項

- **Storage**：本網站沒有使用 Storage；若專案中有 bucket，請依 SQL 檔最後的檢查清單逐項確認權限。
- **申請洗版**：任何人都能送出「待確認」申請（這是設計上的需求），但無法讀取或核准。若遇到大量垃圾申請，可在 SQL Editor 刪除：
  `delete from public.blackteam_requests where status = 'pending' and created_at > now() - interval '1 hour';`
- **已處理申請清理**：可定期刪除舊資料：
  `delete from public.blackteam_requests where status <> 'pending' and created_at < now() - interval '90 days';`
- 義工端的「待確認」標記只存在該裝置的瀏覽器中；管理者核准後會自動消失，退回的申請標記則會在 14 天後自動清除，義工也可再次點擊重新送出。
- 本機自訂 Supabase 連線（`blackteam_supabase_cfg`）功能保留，只影響使用者自己的瀏覽器。
