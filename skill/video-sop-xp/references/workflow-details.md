# Workflow details and failure cases

Read this for historical rationale and timing evidence. The current workflow is defined by `SKILL.md`; for page capabilities and synchronization requirements, read [workbench-contract.md](workbench-contract.md). Historical descriptions below are not proof of current UI support.

## Table-video is a separate system

This skill and `table-video` both describe video production, but they are not the same workflow.
Mixing them was the single largest defect in the first attempt.

| This skill | table-video |
| --- | --- |
| `脚本.json` is the source | `state.json` is the source |
| Two gates: outline, script | Many stages with formal approvals |
| No QA table | `06_审片与QA/QA状态表.md` |
| No 制作大段表 | Generated 制作大段表 |
| Node scripts under this skill | `workflow.mjs apply`, revision numbers |

If `00_本期控制/state.json` already exists in the project, **do not extend it and do not delete
it**. Read nothing from it. Mention to the user that it came from table-video and can be removed
once this workflow's artifacts are in place.

## Why the outline is capped at 40 lines

The first attempt produced a 130-line outline with eight open decisions. The user could not see
the plan for the analysis. An outline exists to answer four questions:

1. How many segments?
2. What does each segment accomplish?
3. What single visual motif carries the film?
4. What is missing?

Anything else belongs in the script or the review page.

## Why block-level SRT must stay `未对点`

SRT with three cues over sixty seconds carries no sentence boundaries. Splitting it requires
guessing where one sentence ends. Guessing is allowed for planning, but the result is not evidence.
Marking it `词级对点` claims precision the source cannot support and poisons later QA.

The correct claim is: "The cue starts at 18.49 s; the sentences inside it are estimated."

## Why `draft.mjs` exists

Without a skeleton, the model jumps from outline straight to prose and never produces per-shot
timing. The skeleton forces four things at once:

- Shot IDs exist before prose.
- Every shot has a `vo` slice.
- Timing is continuous.
- Long sentences are split mechanically, not by feel.
- Segment directories exist as soon as `segments` is fixed, so assets and design files have a
  home before anyone starts writing shots.

Editing a skeleton is faster and safer than writing JSON from scratch.

## Why assets get re-homed after the outline

Assets are registered before the outline is agreed, so they all land in `公共/`. Once the segment
table is fixed, the same mapping can place them: edit `归段.json`, rerun `assets.mjs --apply
--assign`, and the file moves into `04_素材/Dxx_*/` while the index `file` and `seg` update
together. Doing this by hand is where index and disk drift apart; the validator then fails with a
location mismatch that looks like a cross-segment bug rather than a bookkeeping one.

## Why the validator blocks cross-segment asset references

Assets are physically stored under `04_素材/<seg>/`. A shot in `D02` referencing `D03`'s asset
means either the shot is in the wrong segment or the asset is misplaced. Both are silent errors
during production. Blocking them at validation keeps segment-level regeneration honest: redoing
`D02` must touch only `D02` directories and `D02` shots.

## Failure case: the five-block fake storyboard

First attempt output:

```
D01 开场          0.0–18.5s   (one shot)
D02 什么是协作    18.5–32.0s  (one shot)
D03 为什么协作    32.0–37.5s  (one shot)
D04 各有所长      37.5–50.0s  (one shot)
D05 一加一大于二  50.0–60.4s  (one shot)
```

That is a section outline, not a shot list. It gives the animator nothing to animate and the user
nothing to review. `draft.mjs` turns the same SRT into 27 shots because it splits on punctuation
and caps each shot at six seconds before the model refines it.

## Failure case: precise-looking timing

The first attempt wrote `00:12.4–00:16.9` for shots derived from a three-cue SRT. Those numbers
look authoritative but came from proportional distribution. The review page then presented them
as if they were measured. Every split shot must stay `未对点` until the user supplies word-level
alignment.

## Failure case: transcript as a report

The first attempt wrote a transcript over 100 lines including silence detection tables, a
13-row disputed-word matrix, and duration anomaly analysis. The useful content was the cue table
and six disputed words. Anything that belongs in the script (`note`) or the review page (silences,
reading speed) should not be duplicated in the transcript.

## Workbench vs review page

Two pages read the same `脚本.json`; they are not interchangeable.

| | `审阅.html`（review.mjs） | 工作台（studio.mjs） |
| --- | --- | --- |
| Purpose | Freeze a snapshot for gate two | Edit the script in place |
| Writes | Nothing | `脚本.json`, `索引.json`, moves asset files |
| Lifetime | Regenerate after every script change | Long-running local server, `Cmd+S` saves |
| Assets | Thumbnails baked in as base64 | Real previews streamed from `04_素材/` |
| Risks | Static list | Same `validate.mjs` output, refreshed after save |

The review page is the "look at it and say yes" artifact. The workbench is the "let me fix S04 myself" artifact. Both are derived views; `脚本.json` stays the only source.

## Why the workbench saves into the project directory

The user asked to manage video generation as an engineering project: assets prepared, storyboard designed, motion intent written — all on disk, before any animation exists. A browser editor that only keeps state in the page would recreate the drift problem this workflow exists to prevent. So save is defined as a write-through:

1. Merge the page state into `脚本.json` (only fields in the schema; unknown keys are dropped).
2. Merge asset edits into `索引.json`.
3. `reconcileIndex()` moves files so their directory matches `seg`, and promotes `待补`/`我来做` to `已有` when the file exists. It is called with the in-memory segment table, so a segment renamed on the page is used for the move before `脚本.json` is rewritten. `待确认授权` is never auto-promoted: a file on disk does not prove permission. See the workbench contract before modifying this behavior.
4. Append one line to `changes`, e.g. `工作台：改了 镜头 S04；素材 M02`.

Because step 3 re-homes files, a user dragging M02 from `公共` to `D01` in the inspector ends up with the file physically under `04_素材/D01_*/`, which is what the validator demands.

## Feeding rendered assets back in (反哺)

The better model that renders animation produces files, not script edits. Those files come back through the asset directory, never through the script:

```text
better model ──writes──> 04_素材/<Dxx_段>/<图片|视频|音频>/<名字>.mp4
                                │
              assets.mjs --apply  or  工作台「收编外部文件」
                                ▼
                    索引.json: M07 已有  外部产出，自动登记
                                ▼
                    脚本.json 的 shots[].assets 引用 M07
```

Rules that keep this safe:

- The workbench only adopts files under `04_素材/`, inside a `<段>/<类型>/` folder. Anything at the top level or in unknown folders is ignored.
- A file that already matches an index entry (by relative path) is not adopted twice.
- An asset whose `status` was `待补` becomes `已有` automatically once its file exists — no manual status flipping, no fake completion.
- If the external model produces a file for a different segment, put it in that segment's folder; `reconcileIndex` will align the index to the disk, not the other way around.
- Adopted assets still have to be referenced by a shot before validation passes (rule 5), so adopting a file never silently changes the storyboard.

## Review page reading guide

| Page element | What it tells you |
| --- | --- |
| Shot block width | Real seconds; wide blocks are slow |
| Red shot block | References a `待补` asset |
| Reading bar height | On-screen characters per second |
| Action dot | Whether the shot has a described main change |
| Sound triangle | Where sound events land |
| Asset row highlight | Every shot that uses the asset |
| Risks panel | Machine-computed issues, not user opinions |

## When to stop and ask

Ask only when the answer changes what you write next:

- A proposed segment split changes the agreed structure → obtain content confirmation before applying; an explicit user instruction to change it already supplies that decision.
- Frame size changes composition → ask once, early.
- The user's scope differs from what the narration promises → ask before the outline.
- A missing asset blocks a whole segment → ask before the script.

Do not ask about implementation details, visual style specifics, or sound file choices; those are
later stages or the user's own material.
