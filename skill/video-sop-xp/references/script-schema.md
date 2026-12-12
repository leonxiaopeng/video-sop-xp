# Script schema (`03_视觉设计/脚本.json`)

`脚本.json` is the single source of truth for timing, assets, and intent. The review page and CSV
are generated from it. Never hand-edit generated files.

## Top level

```json
{
  "version": "v01",
  "project": {
    "title": "影片标题",
    "width": 1920,
    "height": 1080,
    "fps": 30,
    "duration": "00:60.4",
    "audio": "M01",
    "bgm": { "present": true, "note": "轻纸感垫底，D03 停一拍处留空" }
  },
  "segments": [
    { "id": "D01", "name": "开场", "dir": "D01_开场", "from": "00:00.0", "to": "00:08.2" }
  ],
  "shots": [],
  "changes": ["v01：首版"]
}
```

| Field | Type | Rules |
| --- | --- | --- |
| `version` | string | `v01`, `v02`, … Increment on every approved revision |
| `project.width` / `height` | number | Pixels; must match the delivery aspect ratio |
| `project.fps` | number | Frames per second |
| `project.duration` | `mm:ss.s` | Measured audio length, never estimated |
| `project.audio` | asset ID | Must exist in `04_素材/索引.json` |
| `project.bgm` | object | Whole-film BGM only; never repeat per shot |
| `segments[].dir` | string | Directory name, no path separators; matches `04_素材/<dir>/` |
| `shots` | array | Sorted by `from`; must cover the full timeline without gaps |
| `changes` | string[] | One line per version |

## Shot fields

| Field | Required | Intent-level content | Forbidden |
| --- | --- | --- | --- |
| `id` | yes | `S01` upward, globally unique, never reused | Reusing a deleted ID |
| `seg` | yes | Segment ID from `segments` | A segment not declared |
| `from` / `to` | yes | `mm:ss.s`, adjacent shots touch exactly | Overlap, gap, or missing |
| `sync` | yes | `句级对点` / `词级对点` / `未对点` | Precise timing without evidence |
| `vo` | yes | Verbatim narration, no paraphrase | Rewriting into written prose |
| `scene` | yes | Who/what is visible and where; first sentence is the main change | Coordinates, sizes, colors |
| `onscreen` | no | Text the audience reads but the narrator does not say | Full subtitle lines repeated |
| `assets` | yes | Asset IDs with optional in/out range; `[]` for pure vector drawing | File paths |
| `action` | yes | Who moves, which word triggers it, where it goes, who reacts late | Easing, frames, pixels |
| `transition` | yes | How this shot arrives from the previous one; `同场连续` when continuous | — |
| `sound` | no | `[{ event, source, detail, at }]`, `[]` when silent | Filling every shot with SFX |
| `note` | no | Asset risk, open questions, handoff to the next shot | Implementation notes |

## Asset references

```json
{ "id": "M03", "in": "00:03.0", "out": "00:06.0", "region": "登录区" }
```

- `in` / `out` apply to video only; use `null` for images.
- `region` describes which part of the asset is used, in words.
- A shot in segment `D02` may only reference assets whose `seg` is `D02` or `公共`.

## Sound sources

| Value | Meaning | Later handling |
| --- | --- | --- |
| `原声` | Audio baked into the asset video | Keep that segment |
| `开源库` | From an open SFX library; `detail` holds the search term | Find by term |
| `合成` | Procedurally generated | Build in production |
| `人声` | The narration itself | Add nothing |
| `无` | Silence | — |

`at` uses a word anchor (`词：各自`) or a second value, never a frame number.

## Granularity checks

| Metric | Healthy | Flag |
| --- | --- | --- |
| Shots per minute | 20–40 | Under 15 |
| Shot length | 1–4 s | Over 4 s is a risk, over 8 s is an error |
| On-screen reading speed | Under 6 characters/second | Over 6 |
| Segment count | 4–8 for a one-minute video | One giant segment |

## Director intent within the existing schema

Read [director-playbook.md](director-playbook.md) when filling these fields. Global direction lives in `导演说明.md`; do not create another timeline there.

- `scene`: describe the focal subject, framing and visible state.
- `action`: describe the trigger, main change, response and reading window, without frame/easing parameters. A word anchor is a proposed cue until measured.
- `transition`: explain how attention and persistent objects pass to the next view.
- `note`: preserve user suggestions; optionally label purpose, evidence/constraints and the concrete question to review.
- `sound` and `project.bgm`: describe desired function and source type only; entries do not assert that sound files exist or have been generated.

These are authoring conventions, not new JSON fields or automatic creative-quality validation.
