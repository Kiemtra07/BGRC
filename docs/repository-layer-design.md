# Thiết kế lớp kho (repository) thay cho `appState`

Tài liệu này là bước kế tiếp của Pha 2.2 trong `planup.md` (N01, N02). B1 đến B5 đã làm; phần còn lại là thiết kế. Mọi con số lấy từ mã hiện tại và từ `docs/PERF_BASELINE_WORKFLOW.md`; chỗ nào chưa đo được thì ghi rõ.

## 1. Vì sao cần

Mỗi lệnh ghi hồ sơ tốn thời gian tỉ lệ với số hồ sơ trong kho, bất kể lệnh đó đổi gì. Mốc đo ngày 19/12/2026 ở chế độ bộ nhớ:

| Số hồ sơ | Một bước workflow |
|---|---|
| 0 | khoảng 5 ms |
| 5.000 | khoảng 410 ms |
| 20.000 | khoảng 1.720 ms |

Trên một PostgreSQL 16 thật chạy cục bộ (đo ngày 20/12/2026, chi tiết ở `docs/PERF_BASELINE_WORKFLOW.md`) cùng bước đó tốn khoảng 15 ms, 950 ms và 4.000 đến 4.700 ms, gấp 2,4 lần chế độ bộ nhớ. Mục tiêu của Pha 2.4 là không quá 100 ms ở 20.000 hồ sơ trên PostgreSQL thật, tức giảm khoảng 40 lần so với mốc đó.

Cơ sở dữ liệu không phải chỗ nghẽn: ghi lại bản lưu 20.028 hồ sơ mất 26 ms và đọc 20.036 vân tay mất 3 ms. Hồ sơ CPU của một lượt 20.000 hồ sơ cho thấy `structuredClone` chiếm 31,7%, `jsonSnapshot` của phép gộp ba chiều 14,2% và dọn rác 12,1%. Băm vân tay chỉ cỡ 3,6%. Vì vậy ghi từng dòng `finding_records` mà vẫn sao chép sâu và gộp ba chiều cả state thì gần như không nhanh hơn; B5 phải bỏ hồ sơ ra khỏi cả ba việc đó, không chỉ đổi nơi ghi. Bỏ riêng các lần sao chép thừa (không đổi hành vi) đã hạ một bước ở 20.000 hồ sơ từ khoảng 4,4 giây xuống 3,2 giây; phần còn lại chỉ B5 mới gỡ được.

Nguyên nhân nằm ở đường ghi `persistLocalState` (`server/src/runtime/persistence.ts`), có hơn 80 chỗ gọi trong 22 tệp, 18 chỗ ở `routes/findings.ts`. Mỗi lần gọi:

1. Dựng bản lưu của cả trạng thái bằng `structuredClone` (`withoutLedgerArrays`).
2. Gộp ba chiều với bản mới nhất trong kho (`threeWayMergeState`).
3. Ghi lại toàn bộ dòng `app_state_snapshots`. Ở PostgreSQL, việc này nằm trong một giao dịch giữ khoá `pg_advisory_xact_lock(hashtext('audit_bgs_app_state'))`, đọc cả payload JSON rồi ghi cả payload (`updateWithWorkflowEvents`).
4. Sau khi ghi, `syncFindingRecords` băm lại mọi hồ sơ (`findingContentHash`) để biết dòng nào đổi trong bảng `finding_records`.

Hai hệ quả ngoài tốc độ: mọi lệnh ghi của mọi người dùng xếp hàng sau một khoá duy nhất, và bảng `finding_records` chỉ là bản chiếu của snapshot chứ chưa phải nơi ghi.

## 2. Hiện trạng của `appState`

`server/src/runtime/state.ts` có 36 trường, được đọc hoặc gán ở 537 chỗ trong 46 tệp. Chia theo nơi lưu thật:

**Đã nằm ngoài snapshot (có bảng hoặc sổ riêng khi chạy PostgreSQL):**

| Trường | Nơi lưu |
|---|---|
| `workflowEvents` | sổ `workflow_events` (append-only) |
| `securityEvents` | sổ sự kiện an ninh (append-only) |
| `authSessions` | bảng `auth_sessions` khi có migration 0132 |
| `idempotencyRecords` | bộ nhớ chống lặp riêng |
| `loginAttempts`, `usedTotpCounters` | bảng trạng thái an ninh đăng nhập |

**Còn nằm trong snapshot, ghi nhiều (đường nóng):**

| Trường | Chỗ dùng | Tệp | Gán lại |
|---|---|---|---|
| `findings` | 38 | 18 | 6 |
| `evidences` | 17 | 8 | 3 |
| `findingFollows` | 10 | 4 | 3 |
| `pendingEvidenceUploads` | 14 | 4 | 6 |
| `importBatches` | 8 | 4 | 2 |
| `stagingRows` | 7 | 5 | 2 |

**Còn nằm trong snapshot, ghi hiếm (cấu hình do quản trị viên đổi):** `appUsers` (70 chỗ), `orgUnits` (49), `auditCampaigns` (42), `reportChannels` và `reportChannelVersions` (47), `reportDefinitions`, `dashboardDefinitions`, `reportCatalogConfiguration`, `securitySettings`, `credentialDirectory`, `authenticatorCredentials`, `recoveryCodeSets`, `workspaceAccepted`, `workspaceWatchTargets`, `slaExtensions`, `googleDriveOAuthCredential`.

Kết luận từ bảng: chi phí ghi đến từ `findings` và `evidences`, không phải từ cấu hình. Không cần tách mọi nhóm; tách hồ sơ và minh chứng là đủ để đạt mục tiêu, các nhóm cấu hình ghi hiếm có thể ở lại snapshot sau một bộ bọc mỏng.

## 3. Ràng buộc

- Hành vi bên ngoài không đổi: mã lỗi, thứ tự sự kiện, quyền theo phạm vi. 80 test vàng (`tests/golden/`), 17 test hợp đồng và bộ OpenAPI là lưới an toàn; mỗi bước dưới đây phải qua đủ chúng.
- Chế độ `local-json` và `memory` vẫn phải chạy (phát triển và bản local sau này). Nên lớp kho có hai cài đặt, không chỉ PostgreSQL.
- Đổi nguồn ghi theo `planupp.md` G6: mở rộng, nạp lại, đối chiếu, chuyển, rồi mới dọn. Không bỏ nguồn cũ trong cùng bản phát hành với lần chuyển. Bảng `finding_records` chỉ thành nguồn ghi khi đối chiếu xong và không còn lệch.
- Phép gộp ba chiều hiện tại là cách xử lý hai lần ghi đồng thời. Khi ghi theo từng hồ sơ phải có cơ chế thay: số phiên bản trên từng dòng (xem mục 5).

## 4. Giao diện đề xuất

Một kho cho một nhóm dữ liệu, nhận qua tham số thay vì đọc biến toàn cục. Mẫu cho hồ sơ (TypeScript, chưa có trong mã):

```ts
export interface FindingStore {
  get(id: string): Promise<VersionedFinding | undefined>;
  list(query: FindingListOptions): Promise<FindingListPage>;
  /** Một bước workflow: mọi thứ cùng thành công hoặc cùng bị bỏ. */
  commit(change: FindingChange): Promise<VersionedFinding>;
}

export interface FindingChange {
  finding: Finding;
  expectedVersion: number;            // phiên bản người gọi đã đọc
  events: WorkflowEvent[];            // sổ sự kiện
  evidenceCountDelta?: number;
  outbox?: OutboxEvent[];
  approvalAssignments?: ApprovalAssignment[];
  idempotency?: IdempotencyCompletion;
}
```

`FindingListOptions` và `FindingListPage` đã có trong `repositories/finding-records.ts` (cursor theo `(created_at, finding_id)`), nên phần đọc không phải thiết kế lại.

Hai cài đặt:

- `SnapshotFindingStore`: bọc `appState.findings` và `persistLocalState` như hôm nay. Dùng cho `local-json`, `memory` và làm bước đệm. Không đổi hành vi.
- `PostgresFindingStore`: ghi một dòng `finding_records` cùng sự kiện, minh chứng, outbox và khoá chống lặp trong một giao dịch, không khoá toàn cục, không đọc cả snapshot.

Cùng mẫu cho `EvidenceStore`. Các nhóm cấu hình ghi hiếm dùng một bộ bọc `ConfigStore` mỏng trên snapshot, chưa cần cài đặt riêng cho PostgreSQL.

## 5. Ranh giới giao dịch và xung đột

Một bước workflow hiện đã đi qua một giao dịch gồm snapshot, sổ sự kiện, lịch sử gán duyệt, outbox và hoàn tất khoá chống lặp (`updateWithWorkflowEvents` với `finalize`). Thiết kế giữ nguyên ranh giới đó, chỉ thay "ghi cả snapshot" bằng "ghi một dòng hồ sơ".

Xung đột: thay gộp ba chiều bằng so phiên bản. Nếu `expectedVersion` lệch phiên bản trong kho thì trả lỗi xung đột cho người gọi đọc lại.

Hôm nay `threeWayMergeState` (`server/src/state/three-way-state-merge.ts`) gộp đệ quy theo trường và theo khoá thực thể, nên hai người sửa hai trường khác nhau của cùng hồ sơ đều được ghi; chỉ khi cùng sửa một trường mới ném `STATE_MERGE_CONFLICT`. So phiên bản theo dòng sẽ từ chối cả trường hợp đầu. Đây là thay đổi hành vi nhìn thấy được. Chủ hệ thống đã chọn ngày 22/12/2026 là giữ gộp theo trường, nên B5 gộp theo trường trên từng hồ sơ thay vì so phiên bản.

## 6. Thứ tự thực hiện

| Bước | Việc | Cần PostgreSQL thật | Đổi hành vi |
|---|---|---|---|
| B1 | Đọc hồ sơ qua một đường vào có tên (`runtime/finding-store.ts`), cài đặt trên snapshot. **Đã làm**: 24 chỗ gọi trong 15 tệp | Không | Không |
| B2 | Ghi hồ sơ qua một cửa (`commitFindings` trong `runtime/finding-commit.ts`), vẫn gọi `persistLocalState` bên trong. **Đã làm**: 16 chỗ ở 5 tệp, gồm 12 route trong `findings.ts` | Không | Không |
| B3 | Ghi bản chiếu trong cùng giao dịch với snapshot sau cờ `FINDINGS_WRITE_PATH=dual` (mặc định `async`, như cũ). **Đã làm**: `finalize` của `updateWithWorkflowEvents` nhận trạng thái vừa ghi, `PostgresFindingRecords.syncWithin` chạy trên giao dịch đó, lệnh SLA cũng chiếu. Điều kiện `WHERE version = expected` thuộc về B5 vì nó chỉ có nghĩa khi chọn xong cách xử lý xung đột | Có | Không (cờ tắt thì như cũ) |
| B4 | Đối chiếu bản chiếu với snapshot: `npm run db:verify:finding-records` (chỉ đọc, thoát mã 1 nếu lệch). **Đã làm**, và nó lộ ra một lỗi thật: vân tay phụ thuộc thứ tự khóa (xem dưới). Không lệch mới được qua sang B5 | Có | Không |
| B5 | Chuyển: `finding_records` là nơi lưu, snapshot thôi mang `findings`, sau cờ `FINDINGS_STORAGE=records` (mặc định `snapshot`). **Đã làm** (xem dưới). Dọn nguồn cũ ở bản phát hành sau | Có | Không (giữ gộp theo trường) |

Sau `findings`, lặp lại cho `evidences`, rồi `findingFollows` và nhóm nhập liệu.

### Điều B2 làm và chưa làm

`commitFindings({ events, completeIdempotency, approvalAssignmentHistory, outboxEvents })` ghi các sự kiện vào sổ theo thứ tự rồi gọi `persistLocalState` với phần còn lại. Bảy lệnh workflow, duyệt mục con, thêm mục con, tạo hồ sơ, đặt dấu sao, giao lại bước duyệt, nhập hồ sơ, nhập theo đợt, bàn giao hàng loạt và đổi đơn vị đều đi qua đây. `tests/unit/finding-commit.test.ts` khóa thứ tự, việc chuyển nguyên tùy chọn, và việc cả bảy route `/actions/` không còn tự gọi `persistLocalState` hay `recordWorkflowEvent`.

B2 mỏng có chủ ý. Hồ sơ vẫn được sửa tại chỗ ở route (`Object.assign(finding, updated)` và gán trường), và cửa chưa biết hồ sơ nào đã đổi hay phiên bản đã đọc. Hai thứ đó chỉ có tác dụng khi nơi lưu ghi từng dòng, nên B3 thêm `changed` và `expectedVersion` vào cửa và sửa từng route một lần nữa; thêm sớm thì chỉ là tham số không ai dùng. Giá trị của B2 là sau này đổi nguồn ghi ở một hàm thay vì 16 chỗ, và sổ sự kiện không còn bị ghi rời khỏi lần ghi trạng thái ở các route đã chuyển.

Hai chỗ còn gọi `persistLocalState` trực tiếp trong `findings.ts` là theo dõi hồ sơ (2) và minh chứng (4). Chúng ghi `findingFollows` và `evidences`, thuộc kho riêng sẽ tách sau `findings` theo mục trên, nên test hiện liệt kê đúng sáu route đó. Dấu sao hồ sơ vẫn tự gọi `recordWorkflowEvent` trong vòng lặp vì nó phải ghi sự kiện trước `addWorkspaceTarget`; gộp vào cửa sẽ đổi thứ tự khi `addWorkspaceTarget` ném lỗi.

Cửa nằm ở tệp riêng chứ không ở `finding-store.ts` vì `persistence.ts` nạp `finding-support.ts`, nơi đọc hồ sơ qua `findingStore`; gộp hai tệp tạo vòng nhập tệp. Khi `persistence.ts` được thay ở B5, hai tệp này nhập làm một.

Một lỗi có từ trước lộ ra khi đọc lại lệnh nộp và đã được tái hiện rồi sửa. `submit-branch` gán `finding.approvalRoute = approvalRoute` thẳng lên hồ sơ đang sống trước khi `executeSubmitBranch` kiểm tra bước chuyển, nên lệnh bị từ chối vẫn đổi người duyệt. Hai đường tái hiện được: nộp lại một hồ sơ đã nộp với người kiểm soát khác (409 `INVALID_TRANSITION`), và người không có vai trò nộp gọi lệnh trên hồ sơ chưa nộp (hồ sơ `PENDING` bỗng có tuyến). Đọc lại bằng GET thấy tuyến đã đổi trong khi phiên bản không tăng và không có sự kiện nào. `persistLocalState` ghi cả state, nên lần ghi kế tiếp của bất kỳ request nào trên cùng tiến trình sẽ mang thay đổi đó vào kho; bước này cũng đi vòng qua kiểm quyền giao lại ở `approval-route/reassign`. Lỗi có sẵn ở `app.ts` trước khi tách, không do B1 hay B2 gây ra. Cách sửa: dựng tuyến lên một bản nháp của hồ sơ, đưa bản nháp cho `executeSubmitBranch`, và chỉ `Object.assign` vào hồ sơ sống sau khi lệnh được chấp nhận. Test `tests/integration/submit-branch-failed-command.test.ts` giữ cả hai đường tái hiện và đường nộp hợp lệ. Bài học cho B3 trở đi: ghi từng dòng không chấp nhận trạng thái nửa vời, nên mọi lệnh phải dựng bản mới rồi mới gộp; lệnh nộp là chỗ duy nhất thấy được dạng này. Đã rà mọi phép gán lên hồ sơ trong `routes/findings.ts` và vòng bàn giao trong `routes/admin-handovers.ts`: lệnh giao lại, thêm ý sai sót, đánh giá ý sai sót và sáu lệnh duyệt còn lại đều kiểm xong mới gán. Các hàm tuyến duyệt (`pinStageApprover`, `resolveApprovalRoute`, `reassignApprovalStage`) trả đối tượng mới chứ không sửa tại chỗ. Việc còn lại thuộc loại khác: khi `commitFindings` ném lỗi sau khi hồ sơ đã sửa, bộ nhớ vẫn giữ bản đã sửa; đó là tính chất của việc giữ cả state trong tiến trình và sẽ đổi ở B5.

### Điều `finding_records` đã làm sẵn

Bản đầu của mục 6 viết B3 như thể bảng chưa có phiên bản. Chạy `npm run db:migrate` lên một PostgreSQL thật cho thấy không phải vậy. Bảng `finding_records` (migration 0121, thêm `source_revision` ở 0124) đã có `version`, `content_hash`, `evidence_count`, `payload` JSONB nguyên vẹn và chỉ mục theo ba mức phạm vi. `syncFindingRecords` trong `runtime/persistence.ts` chạy sau mỗi lần ghi snapshot, đẩy lên những dòng có vân tay đổi và xóa những dòng đã mất, có chặn ghi lùi bằng `source_revision`. Đường đọc SQL cũng đã có sau cờ `FINDINGS_READ_PATH=sql`.

Điều chưa có chính là việc thật của B3 đến B5. Bản chiếu chạy ngoài giao dịch của snapshot và lỗi chỉ ghi log, nên nó chưa thể là nguồn sự thật. Mỗi lần ghi vẫn băm `JSON.stringify` cả kho để tìm dòng đổi, nên chi phí tăng theo số hồ sơ. Không có điều kiện `WHERE version = expected` ở đâu cả, và chưa có cờ `FINDINGS_WRITE_PATH`.

### Điều B3 và B4 làm, và lỗi vân tay mà B4 tìm ra

`FINDINGS_WRITE_PATH=dual` ghi bản chiếu từ trạng thái `next` vừa gộp, trên đúng giao dịch đã giữ khóa ghi và đã ghi snapshot, với `source_revision` là phiên bản vừa ghi. Hai nơi cùng COMMIT hoặc cùng ROLLBACK. Lỗi ở bảng chiếu nổi lên và hủy cả lệnh, còn bộ nhớ trở về điểm kiểm tra như mọi lần ghi hỏng khác. Chế độ `async` giữ nguyên: ghi sau COMMIT, lỗi chỉ ghi log. Bộ kiểm tra `tests/postgres/findings-write-path.test.ts` (`npm run test:postgres`, cần `PG_TEST_URL`, không nằm trong CI vì CI chưa có PostgreSQL) chạy cả hai chế độ: ca nguyên tử đỏ ở `async` (lệnh trả 201 dù bản chiếu bị từ chối, snapshot đã ghi) và xanh ở `dual`.

Lệnh đối chiếu của B4 tìm ra một lỗi có từ trước. `findingContentHash` băm `JSON.stringify(finding)`, mà JSONB sắp khóa theo độ dài rồi theo chữ cái còn đối tượng trong bộ nhớ giữ thứ tự lúc dựng. Hồ sơ vừa tạo hoặc vừa thêm khóa mới (như `approvalRoute`) có vân tay khác với chính nó khi đọc lại từ database. Đo trên snapshot 20.000 hồ sơ: ba hồ sơ do tiến trình vừa chạy ghi bị báo lệch, các hồ sơ nạp từ database thì khớp. Với `FINDINGS_READ_PATH=sql`, `assertCoverage` so vân tay của hồ sơ đã nạp từ database với vân tay đã lưu, cùng kiểu so mà lệnh đối chiếu vừa báo lệch. Suy ra lần khởi động lại sau khi có hồ sơ mới ghi có thể dừng với `FINDING_RECORDS_NOT_BACKFILLED`. Tôi chưa tái hiện được việc khởi động bị từ chối, chỉ tái hiện được lệch ở lệnh đối chiếu. CI và bộ test cũ đều xanh vì chúng chưa bao giờ đọc lại từ một database thật rồi so.

Sửa: băm JSON chuẩn tắc (khóa sắp ở mọi cấp, mảng giữ thứ tự, bỏ `undefined` như `JSON.stringify`). Test đỏ trước khi sửa ở hai nơi: unit (khóa đảo thứ tự cho cùng vân tay) và PostgreSQL thật (9 hồ sơ lệch ngay sau lệnh ghi). Chi phí đo được: băm 20.000 hồ sơ từ khoảng 95 ms lên khoảng 260 ms. Mọi vân tay đã lưu đổi, nên sau khi triển khai phải chạy lại backfill (runbook có mục riêng).

Đo một bước ghi ở 20.000 hồ sơ trên PostgreSQL cục bộ, 3 hồ sơ mỗi lần, cùng container và cùng ngày (trung bình bảy trung vị theo bước): `async` với cách băm cũ 3.020 ms, `dual` với cách băm cũ 3.121 ms, `dual` với cách băm mới 3.388 ms. Chênh lệch giữa các lần chạy cỡ 7 đến 10%, nên `dual` thêm khoảng 3% là trong sai số, còn cách băm mới thêm khoảng 9% so với mốc ban đầu. Lần ghi đầu tiên sau khi đổi cách băm ghi lại cả 20.000 dòng nên chậm khoảng 7 giây, một lần. Mọi con số này nằm trên đường mà B5 sẽ gỡ.

### Hai instance ghi đồng thời, và xung đột giả tìm ra

Ca cuối của `tests/postgres/findings-write-path.test.ts` nạp mô-đun hai lần để có hai instance riêng (state riêng, pool riêng, cùng một snapshot) rồi cho cả hai nhập hồ sơ khác nhau cùng lúc, bốn vòng. Lần đầu chạy, một trong hai lệnh luôn trả 409 `STATE_MERGE_CONFLICT`, ở cả `async` lẫn `dual` (6 trên 6 lần), tại `reportCatalogConfiguration.updatedAt`. Hai lệnh không đụng cùng dữ liệu nào.

Nguyên nhân: `hydrateReportCatalogConfiguration` chạy sau mọi lần ghi và nạp (`restoreDurableLocalState`), và với danh mục báo cáo chưa quản trị viên nào lưu thì nó dựng lại mặc định với `updatedAt` là bây giờ. Bản trong bộ nhớ vì thế khác bản vừa ghi đúng một trường đó. Khi hai instance ghi chen nhau, phép gộp ba chiều thấy cả hai bên đổi trường đó khác nhau so với nền và báo xung đột. Trên Vercel, request đọc nạp lại state nhưng request ghi thì không (`shouldHydrateRuntimeStatePerRequest` chỉ nạp cho phương thức đọc), nên một instance có thể ghi từ bản cũ và gặp đúng lỗi này; tôi chưa tái hiện điều đó ngoài bài thử. Chỉ ảnh hưởng triển khai chưa lưu danh mục báo cáo lần nào.

Sửa: bản dựng lại giữ `updatedAt` đã lưu, chỉ đóng dấu giờ hiện tại khi chưa có bản nào. Test đơn vị đỏ trước khi sửa (`tests/unit/report-catalog-hydration.test.ts`), và ca hai instance chạy 3 lần liền ở mỗi chế độ đều qua sau khi sửa. Đây là bằng chứng nhỏ, không phải bằng chứng cho G1 đến G3: hai instance trong một tiến trình, một lần nhập, một loại lệnh, và chưa có lệnh nào cùng sửa một hồ sơ. Câu hỏi xung đột của B5 vẫn chưa có dữ liệu thật.

### Hành vi xung đột hôm nay, đo trên PostgreSQL thật

Đây là dữ liệu cho quyết định của B5. Ca cuối của bộ `tests/postgres` dùng ba instance nạp state lúc hai hồ sơ vừa được tạo, rồi cho mỗi instance một lệnh ghi (đặt dấu sao, dùng `expectedVersion`):

| Tình huống | Kết quả | Mã |
|---|---|---|
| Instance cũ sửa một hồ sơ khác với hồ sơ instance kia vừa sửa | Cả hai qua; phép gộp ghép hai thay đổi, mỗi hồ sơ tăng đúng một phiên bản | 200 và 200 |
| Instance cũ sửa đúng hồ sơ instance kia vừa sửa, còn giữ phiên bản cũ nên qua được kiểm tra `expectedVersion` của chính nó | Bị từ chối; database giữ nguyên bản của bên ghi trước | 409 `STATE_MERGE_CONFLICT` |
| Instance đã theo kịp (vừa ghi thành công hoặc vừa nạp) nhận `expectedVersion` cũ | Bị từ chối ngay ở kiểm tra phiên bản của route | 409 `VERSION_CONFLICT` |

Một lệnh ghi thành công làm instance dùng bản đã gộp, nên một instance chỉ "cũ" cho tới lệnh ghi đầu tiên của nó. Lệnh đã đo tăng `version` và đặt `updatedAt` là giờ hiện tại, và giờ của hai bên luôn khác nhau, nên hai lệnh như vậy cùng sửa một hồ sơ từ hai bản khác nhau luôn xung đột ở phép gộp. Với lệnh này, "giữ gộp theo trường" chỉ có tác dụng giữa các hồ sơ khác nhau, không phải giữa các trường của cùng một hồ sơ. Đây là kết quả của một loại lệnh (dấu sao); các lệnh workflow khác chưa được đo, và tôi chưa kiểm xem chúng có đều đặt `updatedAt` mới hay không.

Hệ quả cho quyết định: chọn "từ chối một bên theo so phiên bản" cho `finding_records` thì kết quả đối với người dùng gần như không đổi cho cùng hồ sơ (vẫn 409, mã đổi từ `STATE_MERGE_CONFLICT` sang `VERSION_CONFLICT`), và hai hồ sơ khác nhau vẫn qua. Phần mà phép gộp ba chiều còn làm được mà so phiên bản không làm được là các nhóm dữ liệu dùng chung ngoài hồ sơ (danh mục báo cáo, lô nhập, và tương tự), nên phép gộp vẫn cần cho phần snapshot còn lại.

### Điều B1 cho thấy về giao diện đề xuất

Khi kê các chỗ đọc `appState.findings` thật, phần lớn không phải "lấy một hồ sơ theo mã" mà là quét cả kho, nên giao diện `get` và `list` ở mục 4 chưa đủ. B1 dùng hàm có tên thay vì một `list` nhận điều kiện tùy ý, vì điều kiện tùy ý không dịch được sang SQL:

| Hàm | Số chỗ gọi | Ghi chú cho B5 |
|---|---|---|
| `get(id)` | 4 | Truy vấn theo khóa chính |
| `inScope(user)` | 5 | Cần điều kiện phạm vi dịch được sang SQL (`security/scope-predicate.ts` đã có `buildScopeClauses`) |
| `anyForCampaign`, `anyForChannel`, `anyForBranch` | 1 mỗi hàm | `EXISTS` có chỉ mục |
| `byImportBatch`, `byCustomer` | 1 mỗi hàm | Truy vấn theo chỉ mục |
| `addNewest` | 3 | Chuyển vào `commit` ở B2 |
| `scanAll()` | 7 | **Việc thật còn lại.** Quét toàn kho: hai chỗ dựng tập khóa nghiệp vụ khi nhập, hai chỗ tìm bước duyệt một người đang giữ, đổi mã đơn vị (sửa hồ sơ tại chỗ), nhật ký, bàn giao. Mỗi chỗ cần một truy vấn riêng |

Hai bất biến B1 giữ để không đổi hành vi. Hàm đọc trả về chính đối tượng trong mảng, vì nhiều route sửa tại chỗ rồi gọi `persistLocalState` (B2 mới thay phần đó). Hàm còn đồng bộ: khi PostgreSQL đến, chúng chuyển thành `Promise` và mọi chỗ gọi, nay đã gom theo tên, thêm `await`. `tests/unit/finding-store-boundary.test.ts` khóa việc chỉ `finding-store.ts` và ba tệp vòng đời (`bootstrap.ts`, `persistence.ts`, `startup-backfill.ts`) được chạm thẳng vào `appState.findings`.

B1 và B2 làm được ngay trên máy phát triển và kiểm bằng bộ test sẵn có. Chúng chưa làm nhanh hơn chút nào; giá trị của chúng là tách điểm đổi nguồn ghi về một chỗ. Tốc độ chỉ đến ở B5, và chỉ đo được trên PostgreSQL thật theo `docs/SCALE_ROLLOUT_RUNBOOK.md`.

### Điều B5 làm và chưa làm

Với `FINDINGS_STORAGE=records`, hồ sơ rời khỏi ba việc đắt nhất nêu ở mục 1: dựng bản lưu, gộp ba chiều và ghi cả JSON.

- Bộ nhớ vẫn giữ đủ hồ sơ, nên các chỗ đọc ở B1 không đổi. Mỗi hồ sơ có một mốc (bản đã lưu gần nhất) và cả kho có một `revision`.
- Lệnh ghi so bộ nhớ với mốc để biết hồ sơ nào đổi (`state/finding-record-merge.ts`). Trong giao dịch đã giữ khóa, nó đọc những dòng có `source_revision` lớn hơn `revision`, gộp ba chiều chỉ các hồ sơ bị chạm, rồi ghi hoặc xóa đúng các dòng đó.
- Gộp dùng lại `threeWayMergeState` trên tập con, nên mã lỗi và đường dẫn trường (`findings[<id>].<trường>`) như cũ.
- Lệnh hỏng thì hồ sơ đã sửa trong bộ nhớ được trả về mốc. Request đọc kéo các dòng đổi và đếm lại số dòng. SLA đọc mọi dòng và chỉ ghi dòng đổi.
- Migration 0134 thêm chỉ mục `source_revision`.

Lỗi tìm ra khi chạy trên PostgreSQL thật: bộ nhớ tự thêm trường lúc chuẩn hóa (ví dụ `isSpecialCase: false`) nên khác mốc, lượt ghi sau coi đó là sửa cục bộ và ghi luôn hồ sơ ấy. Instance cũ sửa đúng trường đó thì bị 409 dù không ai đổi nghiệp vụ. Sửa: chuẩn hóa trước khi ghi và trước khi nhận, để dòng, mốc và bộ nhớ là một bản. Test đơn vị và PostgreSQL giữ ca này.

Chưa làm:

- Mỗi instance vẫn nạp mọi hồ sơ lúc khởi động và giữ trong bộ nhớ.
- Tìm hồ sơ đổi vẫn quét cả kho (`sameJsonValue`, khoảng 35 ms ở 20.000 hồ sơ).
- `evidences` và phần còn lại vẫn nằm trong snapshot, vẫn sao chép và gộp như cũ.
- Dòng bị nơi khác xóa chỉ được phát hiện qua số đếm ở request đọc.

## 7. Rủi ro đã thấy

- `syncFindingRecords` hiện chạy sau mỗi lần ghi và nuốt lỗi (chỉ ghi cảnh báo). Khi bảng này thành nguồn ghi, lỗi không được nuốt nữa.
- Phân tích tổng hợp dùng `readScopedFindingsForAnalytics`, đọc cả tập hồ sơ. Đã có `listAll` nối bằng `nextCursor` cho đường SQL; đường `memory` và `local-json` vẫn đọc mảng.
- `ensureFindingSubItems` và `normalizeFindingSpecialCase` chuẩn hoá hồ sơ lúc nạp. Kho mới phải chạy cùng bước chuẩn hoá ở lúc đọc, nếu không hồ sơ cũ trả về thiếu trường.
- Nhập lô 20.000 dòng ghi nhiều hồ sơ một lúc; `commit` từng hồ sơ không được làm chậm hơn đường nhập lô hiện tại. Cần một `commitMany` hoặc đường nhập riêng.
- Khởi động dùng `repositoryHydrationBaseline` làm mốc gộp. Khi bỏ gộp ba chiều cho hồ sơ, phần mốc này chỉ còn áp cho nhóm cấu hình.

## 8. Cần chủ hệ thống quyết

1. Đã quyết ngày 22/12/2026: giữ gộp theo trường như hôm nay khi hai người sửa cùng lúc.
2. Bản local (Tauri) có giữ snapshot cho hồ sơ không, hay dùng SQLite cùng giao diện `FindingStore`. Liên quan D1 và D3 trong `planup.md`.
3. Mục tiêu p95 100 ms: B5 đạt ở bốn trong bảy bước trên máy phát triển. Chốt lại sau khi đo ở staging.

## 9. Việc chưa biết

- B5 trên PostgreSQL cục bộ ở 20.000 hồ sơ: trung vị 59 đến 79 ms mỗi bước, p95 79 đến 141 ms (`docs/PERF_BASELINE_WORKFLOW.md`). Chưa đo trên staging, nơi có mạng và ổ đĩa thật.
- Số hồ sơ thật của hệ thống đang chạy và tỉ lệ ghi đồng thời: chưa có số liệu.
