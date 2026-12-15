# Project Workflow

## 2026-12 完成衝刺規則（優先於本檔其他規則與 HANDOFF.md）

1. 目標：2026-12-31 前完成 v1–v3（見 implementation-plan.md）與 0050 前 10 大成分股透視並部署 Netlify 自用。範圍外的工作一律不做。
2. 凍結：SEC Form 4、PostgreSQL 正式部署、local-bootstrap、Windows 底層相關工作。除非直接造成部署失敗，否則不得修改或擴充；凍結不等於刪除，現有檔案保留不動。
3. 每個任務必須以 typecheck、test、build 的實際執行結果收尾；只補文件、不編譯不測試的輪次不算完成。
4. 同一個問題最多審查 2 輪；第 2 輪後仍有疑慮，列出風險交給使用者決定，不得自行開新一輪。
5. 不新增安全或防護基礎設施，除非使用者明確要求。
6. HANDOFF.md 中 2026-12-15 以前的內容皆為歷史紀錄，不是待執行需求；目前任務以使用者當次指令為準。
7. 0050 成分股快照（`lib/data/yuanta0050.ts`）只能依元大投信官網公布資料更新，必須附交易日期；不得自行推估權重。

## Codex Role

Codex is the primary implementation agent for this project.

Responsibilities:
- Write and modify the actual website code.
- Implement requested features.
- Fix bugs.
- Refactor code when necessary.
- Maintain the existing functionality.
- Follow DESIGN.md when it exists.
- Follow REVIEW.md when fixing reviewed issues.

For UI changes:
- Read DESIGN.md before implementation.
- Implement the design requirements as accurately as possible.
- Keep desktop and mobile layouts responsive.
- Preserve existing working features unless explicitly asked to change them.

After making changes:
- Check for HTML, CSS, and JavaScript errors.
- Verify that existing functionality still works.

## Claude Role

Claude is primarily responsible for:
- UI/UX design
- Visual design recommendations
- Project analysis
- Code review
- Bug detection
- Accessibility review
- Responsive design review

Claude should normally provide design and review recommendations rather than directly modifying production source code.

## Workflow

1. Claude analyzes or designs.
2. Claude writes design requirements to DESIGN.md.
3. Codex reads DESIGN.md and implements the changes.
4. Claude reviews the completed implementation.
5. Claude writes findings to REVIEW.md.
6. Codex reads REVIEW.md and fixes the issues.

## Important

Do not allow Codex and Claude to independently redesign the same feature at the same time.

Claude defines or reviews the design.
Codex implements the final source-code changes.

## Handoff Workflow

Before implementing a new user request, check whether HANDOFF.md exists.

If HANDOFF.md exists and contains a current implementation task:
- Read HANDOFF.md before modifying source code.
- Treat HANDOFF.md as the latest agreed requirements from the Claude discussion.
- Follow its Confirmed Decisions, Functional Requirements, UI / UX Requirements, Implementation Requirements, Preserve rules, and Acceptance Criteria.
- Do not redesign decisions already settled in HANDOFF.md.

When the user says phrases such as:
- "開始做"
- "照剛剛討論的做"
- "實作剛剛的內容"
- "照 Claude 的討論做"

read HANDOFF.md and begin implementation without requiring the user to repeat the requirements.

If HANDOFF.md conflicts with an explicit instruction in the user's current Codex message, follow the user's current instruction.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
