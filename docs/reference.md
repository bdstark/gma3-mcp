# Configuration and tool reference

[README](../README.md) · [macOS setup](setup/macos.md) · [Windows setup](setup/windows.md)

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `GMA3_BRIDGE_HOST` / `GMA3_BRIDGE_PORT` | `127.0.0.1` / `9800` | Where the Lua bridge listens |
| `GMA3_BRIDGE_TIMEOUT_MS` | `15000` | Per-request timeout; also the default wall-clock budget sent with `gma3_lua` requests |
| `GMA3_ALLOW_LUA` | `1` | Set to `0` to not register the `gma3_lua` tool at all. The console-side switch (`Plugin "gma3_mcp_bridge" "lua"`, off by default) is the enforcement point; this one lets a deployment rule the tool out regardless of console state |
| `GMA3_OSC_HOST` / `GMA3_OSC_PORT` | `127.0.0.1` / `8000` | OSC fallback target (onPC: Menu > In & Out > OSC) |
| `GMA3_OSC_PREFIX` | *(none)* | OSC prefix configured in onPC, without slashes |
| `GMA3_INSTALL_DIR` | `~/MALightingTechnology` | Base folder containing versioned `gma3_<version>` directories; set explicitly on Windows |
| `GMA3_HELP_DIR` | *(auto-detected)* | Override with the exact manual HTML directory (`gma3_<version>/shared/language/HTML`) |
| `GMA3_NET_OUTPUT_HOST` | `0.0.0.0` | Bind address of the `gma3_network_output` listener ([docs](tools/network-output.md#configuration)) |
| `GMA3_NET_OUTPUT_SACN_PORT` / `GMA3_NET_OUTPUT_ARTNET_PORT` | `5568` / `6454` | Ports the listener binds (`0`: ephemeral) |
| `GMA3_NET_OUTPUT_MULTICAST` | `1` | `0`: the listener joins no sACN multicast groups |
| `GMA3_NET_OUTPUT_IDLE_MS` | `60000` | The listener closes after this long with no call |
| `GMA3_AFTER_SAVE_HOOK` | *(none)* | Program started after every verified `gma3_save_show`, with the saved show's name (for example to commit show files to git); see [show.md](tools/show.md) |
| `GMA3_UNDO_GROUPS` / `GMA3_UNDO_EXCLUDE` | off / *(none)* | `1` makes each tool call's commands one console undo group, so one Oops reverts them (bridge 0.55.0). Only commands sent through the bridge's `cmd` op join; property writes, CmdIndirect sends and Lua do not, and `gma3_load_show`, `gma3_save_show` and `gma3_patch_*` are never grouped. While a call runs, an operator's Oops answers "Not possible at the moment". `GMA3_UNDO_EXCLUDE`: more tool names (or `prefix*`) to leave out. `gma3_undo` (bridge 0.56.0) undoes the latest groups after checking they are the console's latest undo steps |

## Tools

| Tool | What it does |
| --- | --- |
| `gma3_status` | Bridge reachability, software version, show file, user; `bridge.show` (`saveNeeded`: unsaved changes, `fileStatus`: ShowLoaded, ShowSaving, …) and `bridge.instance` (new on every bridge start), both from bridge 0.53.0; whether this server build matches its source checkout (`server.build`, [below](#build-staleness)) |
| `gma3_command` | Execute a command line command, returns OK / Syntax Error / Illegal Command |
| `gma3_lua` | Evaluate Lua inside onPC and return the result as JSON. Off until the operator [enables it on the console](lua.md); uses a best-effort execution budget |
| `gma3_lua_api` | Search the live Lua API descriptor (names, arguments, returns) |
| `gma3_get_object` | Properties (and optionally children and schema) of any object |
| `gma3_list_children` | Children of an object with selected property values, paginated; `truncated: true` when more follow, `compact: true` ([below](#pool-usage-and-truncated-listings)) |
| `gma3_objects` | Resolve a range like `Fixture 1 Thru 20` to objects with property values. Page and executor lists are expanded by the bridge (v0.20.0, [below](#page-and-executor-ranges-plugin-v0200)), and so are preset ranges and `+` lists that name the pool (v0.46.0, [below](#preset-ranges-plugin-v0460)); `truncated: true` when more follow, `compact: true` |
| `gma3_pool_usage` | Read-only: per pool, the stored count, the used numbers as ranges, optional `[no, name]` pairs and the first free block of a size; preset pools, a page's executors and every page ([below](#pool-usage-and-truncated-listings)) |
| `gma3_preset_usage`, `gma3_cue_diff`, `gma3_tracking_leaks` | Read-only show analysis over stored cue data: where a preset is used (and the executors that play it) or which cue data points at deleted presets; a per-attribute diff of two cues; candidates for values that keep tracking unintentionally. Bounded scans with coverage and a resume point ([below](#show-analysis-preset-usage-cue-diff-tracking-leaks)) |
| `gma3_dump` | Raw `Dump()` text of an object |
| `gma3_set_property` | `Set()` a property and read it back: plain values (Yes/No, enums, numbers, exact text) are verified, a kept value is an error naming the lock (or saying its state is unknown); references, a macro line's Command and Wait, Tags and reformatted values are returned unverified with the typed tool that checks them |
| `gma3_playback` | Go+, Go-, Pause, Off, Top, Flash, Load, ReSync, ... on a sequence, executor or tag; reads the playback state back a frame later (for a tag, every tagged sequence) ([docs](tools/live-reads.md), [resync](tools/tempo-sync.md#resync)) |
| `gma3_set_fader` / `gma3_get_fader` | Fader levels via `SetFader` / `GetFader` |
| `gma3_sequences`, `gma3_cues`, `gma3_executors`, `gma3_fixtures`, `gma3_pool` | Convenience views; sequences carry the current cue, and `gma3_cues` reads several sequences ([docs](tools/live-reads.md)) |
| `gma3_help` | Read a page of the grandMA3 manual shipped with onPC |
| `gma3_start_bridge` | Start the plugin over OSC when the bridge is down |
| `gma3_tempo_sync_status`, `gma3_configure_tempo_sync` | The tempo-sync plugin (bdstark/gma3-beat-sync): whether it is imported and running, its readings, and its configuration, read back; `gma3_playback` `resync` realigns running phasers ([docs](tools/tempo-sync.md)) |
| `gma3_show_files`, `gma3_save_show`, `gma3_load_show` | List the show files and save the show under the current or a new name; another show's file needs `overwrite: true`; SaveShow's own confirmation is answered. Load another show (unsaved changes refused, saved or discarded as asked) and restart the bridge the load unloaded ([docs](tools/show.md)) |
| `gma3_undo` | Undo the last tool call(s) of this server, one console undo group each (`GMA3_UNDO_GROUPS=1`, bridge 0.56.0), after checking they are the console's latest undo steps; no blind Oops ([docs](tools/undo.md)) |
| `gma3_tags`, `gma3_store_tag`, `gma3_delete_tag`, `gma3_assign_tag`, `gma3_configure_tag` | Tags: the pool and the objects that carry each tag (reverse lookup, paged), create, rename, delete, assign and unassign with protect and `data_pool`, kill type, forwarding, action, appearance and note; `gma3_playback` on a tag reads each tagged sequence back ([docs](tools/tags.md)) |
| `gma3_osc`, `gma3_configure_osc`, `gma3_test_osc_input` | Read and configure OSC input and output (who can send commands, where output goes), and prove input works with a loopback test ([docs](tools/osc.md)) |

Workflow tools (shared result model, see [below](#workflow-tools); details in [`tools/`](tools/)):

| Tool | What it does |
| --- | --- |
| `gma3_select` | Select fixtures by range or group; optional `ClearSelection` first ([docs](tools/fixtures.md)) |
| `gma3_set_attribute`, `gma3_set_color`, `gma3_set_position` | `Attribute "<name>" At ...` on an explicit target or, on request, the current selection; RGB 0–100, pan/tilt with explicit units. Small explicit targets are pre-checked against the fixture type's attributes, and the programmer is read back and compared per fixture in the unit sent ([docs](tools/fixtures.md)) |
| `gma3_clear_programmer` | `ClearSelection`, `ClearActive` or `ClearAll`, chosen explicitly ([docs](tools/fixtures.md)) |
| `gma3_store_cue`, `gma3_store_cue_part` | `Store ... /NoConfirmation` with explicit create / merge / overwrite mode, name and timing set as separate verified steps, and the stored values read back against what the ChannelFilter store preference takes ([docs](tools/cues.md)) |
| `gma3_set_cue_timing`, `gma3_set_cue_trigger` | Edit part timing (fade, delay, out fade, out delay, snap delay) and trigger (Go, Time, Follow, Sound, BPM) with read-back ([docs](tools/cues.md)) |
| `gma3_goto_cue`, `gma3_delete_cue` | `Goto` (a playback mutation) and single-cue `Delete ... /NoConfirmation` with existence checks ([docs](tools/cues.md)) |
| `gma3_store_cues` | A list of cues in one call, each from explicit looks (fixtures + presets, intensity, attribute values), with names, timing, triggers, commands and notes; built in the Preview environment (nothing output, Normal programmer untouched), each look checked before its store and the stored values read back after it, reported per cue ([docs](tools/cuelists.md)) |
| `gma3_edit_cues` | The same trigger and timing, and one name per cue, on a list, range or all cues of a sequence, read back per cue ([docs](tools/cuelists.md)) |
| `gma3_build_chase` | A looping chase into an empty sequence (one cue per look or preset, Time triggers, Wrap Around), then plays it and verifies one observed cycle through the wrap ([docs](tools/cuelists.md)) |
| `gma3_pool_objects` | Copy, move, delete and rename groups, sequences, macros, MAtricks, timecodes, layouts and presets: occupied destinations refused (copy: unless overwrite or merge; move: always), a delete refused while the object is on an executor, referenced by other objects or running (`force: true` overrides), new names checked against the pool; read back ([docs](tools/pool-objects.md)) |
| `gma3_pool_details` | Read-only: the show's filters, worlds, appearances or views, decoded: the attributes a filter or world passes (by name and feature group), a filter's value layers and dynamic rules, an appearance's colour and image, a view's windows ([docs](tools/worlds-filters.md)) |
| `gma3_store_filter` | Store or update attribute filters from attribute names and feature groups (minus `exclude`) and value layers: `Store Filter <n>`, then the Attributes and layers written and read back exactly; taken numbers refused unless `on_taken: "update"` ([docs](tools/worlds-filters.md)) |
| `gma3_set_appearance` | Create or change an appearance (background colour, alpha, image, image mode) and assign it to pool objects (`Assign Appearance <n> At <object>`), read back by handle; a dialog that opens stops the rest ([docs](tools/worlds-filters.md)) |
| `gma3_store_agenda` | Agenda entries (a list per call): a time of day or a twilight time (dawn, sunrise, sunset, dusk with an offset) that runs a sequence, macro or plugin with an action, or a command, with an end date or time, a minute interval and repeat every year; a taken number refused unless `overwrite`, the target checked, the property names read from an entry's schema, the entry disabled while configured and enabled last, every property read back and the Object by address; warns while the console's location is the factory one ([docs](tools/agenda.md)) |
| `gma3_recipes`, `gma3_edit_recipe`, `gma3_cook_recipes` | Read, add, change, move or remove one recipe line of a preset or cue part (references checked, every line read back); cook a preset, part, cue or sequence with an explicit option, verified ([docs](tools/recipes.md)) |
| `gma3_edit_phaser_recipe` | Build one phaser recipe line (group, shape, 2 step presets, MAtricks, speed, phase) in a free preset slot through the Edit Recipe mode: checked first, "Update last object?" prevented (Cancel if it opens), programmer cleared, read back ([docs](tools/recipes.md#gma3_edit_phaser_recipe)) |
| `gma3_store_recipe_cues` | The recipe lines of up to 100 cue parts of one sequence in one call (replace or append; group, preset, MAtricks, the per-line MAtricks and fade columns), with the cue's name and note; references checked once up front, a compact read-back per cue (line count and mismatches), an optional cook of every part ([docs](tools/recipes.md#gma3_store_recipe_cues)) |
| `gma3_assign_to_executor`, `gma3_label_executor` | Inspect, then `Assign Sequence n At Page p.e` (replacing only with `replace`), label, read back ([docs](tools/executors.md)) |

Structured inspection tools (read-only; work with Lua execution disabled; need plugin v0.3.0 or newer, see
[Updating the plugin](tools/inspection.md#updating-the-plugin-required-once-for-these-tools)):

| Tool | What it does |
| --- | --- |
| `gma3_fixture_attributes` | Attributes of one fixture or subfixture with stable identifiers, units, ranges, defaults and DMX channel mapping; unknown metadata is `null`, never inferred ([docs](tools/inspection.md)) |
| `gma3_programmer` | Active programmer values (all fixtures, current selection, or given fixtures) with masks, timing and every phaser step; reports incomplete coverage instead of claiming an empty programmer ([docs](tools/inspection.md)) |
| `gma3_observe_values` | Watches a fixture's programmer or output values for a few seconds and reports the changes; says up front when output cannot be read ([docs](tools/live-reads.md)) |
| `gma3_fixture_output` | DMX output per channel of a fixture: raw 8/16-bit values, percent, and a physical value where the channel function allows a conversion ([docs](tools/inspection.md)) |
| `gma3_dmx` | Raw or percent DMX values of a universe and channel range, with `granted` and optional patch lookup ([docs](tools/inspection.md)) |
| `gma3_dmx_output` | Read-only: universes in use with grant, request and ports, the Art-Net / sACN entries that send each one, the protocols and output stations; each universe explained (not granted, not sent, sent as) (bridge 0.30.0, [docs](tools/dmx-output.md)) |
| `gma3_configure_dmx_output` | Art-Net / sACN output on or off, data entries added, edited or removed, universes' grant request; validated, previewed, read back; `network: true` required before DMX goes onto the network (bridge 0.30.0, [docs](tools/dmx-output.md)) |
| `gma3_network_output` | Read-only, passive: listens to the sACN (UDP 5568) and Art-Net (UDP 6454) DMX the console sends to this machine; per universe protocol, source, priority, fps and values after the console's merge; `samples` for fades; needs no bridge, hints when nothing arrives ([docs](tools/network-output.md)) |
| `gma3_cue_contents` | Stored cue and part data without Goto or Load: timing, command, recipes and preset references (optionally expanded); and the values each part stores, hard and cooked (GetPresetData on the part) ([docs](tools/inspection.md)) |

Structured input tools (KB-05; need plugin v0.7.0 and the operator's `Plugin "gma3_mcp_bridge" "input=keyboard"`;
real console keys are pressed; details in [`tools/input.md`](tools/input.md)):

| Tool | What it does |
| --- | --- |
| `gma3_input_interaction` | `acquire`/`renew`/`end` a leased interaction: explicit ownership for holds across calls; commands from every bridge client are `[busy]` while it is open |
| `gma3_hardkey` | Tap, press or release a logical MA key (PLEASE, STORE, ESC, CLEAR, OOPS, NUM0–9, EXEC, MA) or a 2–4 key combination through validated shortcut/native routes; press needs an interaction |
| `gma3_keyboard` | The same for a raw `Enums.KeyboardCodes` key with explicit shift/ctrl/alt/numlock on press and release |
| `gma3_type` | Unicode text, one character event per code point, into `command-line` (shortcuts disabled by the operator, read back) or an acknowledged `text-field`; control characters refused; never presses Enter |
| `gma3_input_sequence` | Up to 16 ordered taps, presses, releases, combos, text and waits validated as a whole and serviced by the bridge loop; failures stop it, release what it holds and are never replayed |
| `gma3_hardkeys_status` | Read-only: enablement, backend and limitations, ownership records, interactions, sequence, busy descriptor; works with input disabled |
| `gma3_hardkeys_release_all` | Release this server's keys newest first with the stored tuples; `recover: true` re-attempts unresolved releases; works with input disabled |

Patch tools (KB-26; need plugin v0.19.0; no dialogs: one session through the patch edit copy per change; changes
require `exclusive: true` and have no undo; details in [`tools/patch.md`](tools/patch.md)):

| Tool | What it does |
| --- | --- |
| `gma3_patch_types` | Read-only: the show's fixture types and DMX modes with footprint and breaks |
| `gma3_patch_list` | Read-only: fixtures of the live patch (all stages, sub-fixtures) with FID, CID, type, mode, address, breaks, stage; FID range filter |
| `gma3_patch_add` | Add fixtures of one type/mode at consecutive FIDs, patched from an address or the first free block; pre-checked, committed, read back; a stage with a Name (any session on one) needs bridge 0.45.0 |
| `gma3_patch_set` | Readdress (swaps and moves across a fixture's own range work), unpatch (a multi-break fixture break by break, bridge 0.51.0) or rename fixtures |
| `gma3_patch_remove` | Delete fixtures (not ones with sub-fixtures) |
| `gma3_patch_move` | Move fixtures under a top-level grouping fixture (the MA Show Start's FID 1-8) or back to the top level: Cut, ChangeDestination, Paste and the console's Move Fixtures dialog (absolute or relative 3D placement) answered by the bridge; read back against the state before: parent, address, groups, 3D pose (bridge 0.42.0) |
| `gma3_patch_stages` | List the stages (position, name, fixtures, spaces), or create, rename or remove (only empty ones after the first) stages in one patch session; names unique ignoring case, also after a removal; read back from the live patch (bridge 0.48.0; 0.49.0 for the bridge-side removal checks) |
| `gma3_patch_retype` | Move fixtures to another fixture type with the same DMX mode, e.g. from an old GDTF import to a fixed one (the session of `gma3_assign_cell_layout`; bridge 0.29.0) |
| `gma3_patch_library` | Read-only: search the fixture-type library (grandMA3, grandMA2, user, WorldServer) by manufacturer and model; modes when readable; which show types match; `compact` for file names only; every page fits the client (bridge 0.26.0) |
| `gma3_patch_import` | Import one library file into the show: duplicate check, wait for exactly one new type, committed, read back with its modes (bridge 0.26.0) |
| `gma3_patch_remove_type` | Delete a fixture type no fixture uses; reports the renumbered types; its attributes stay (bridge 0.26.0) |
| `gma3_patch_library_add` | Put a `.gdtf` or user `.xml` into the user library over the bridge (content or a server-side path): name, size and content checked first, written in chunks, moved into place on a matching CRC-32, read back (bridge 0.38.0) |
| `gma3_patch_import_mvr` | Patch and place the fixtures of an MVR file: read here (not Partial Show Read), every fixture, stage, type match, FID and DMX range checked first (`patch.check ranges`), then `gma3_patch_library_add` + `gma3_patch_import` for missing GDTFs, `gma3_patch_add` in blocks, `gma3_patch_set` names, `gma3_place_fixtures`; preview; stops at the first failure (bridge 0.58.0; [tools/mvr.md](tools/mvr.md)) |
| `gma3_patch_type_structure` | Read-only: a fixture type's modes with cells, every DMX channel expanded per cell with its attribute, the geometry tree with positions and the model dimensions, in m, cm, mm, ft or in (bridge 0.28.0) |
| `gma3_set_attributes` | Intensity and several attributes on one target in one call, read back per fixture and cell |
| `gma3_apply_preset` | `At Preset` on a target (by number or name); refused for a missing preset or an empty target; read back by the programmer's preset link (bridge 0.27.0) |
| `gma3_release_attributes` | `Off Attribute` (`Off Attribute Thru` for every value) on an established target; read back by comparing the whole programmer, collateral included |
| `gma3_fixture_positions` | Read-only: position, rotation (with its quaternion) and mesh mirroring of fixtures, in m, cm, mm, ft or in, with the axes' meaning |
| `gma3_place_fixtures` | Place fixtures in 3D: positions, rotations (written as one quaternion), mesh mirroring; line, arc and mirror-pair layouts; preview; read back by quaternion; returns a restore list (no undo). A fixture inside a grouping fixture only while every grouping fixture above it is at the origin with no rotation |
| `gma3_layout_cells` | Lay out a fixture's cells (string lights, pixel strands) along a line, square wave, zigzag or points, in explicit units: shared (the type's layout; `affects` must name every fixture that moves) or own (a copy of the type for some fixtures); read back per cell; returns the previous positions (bridge 0.29.0) |
| `gma3_assign_cell_layout` | Move fixtures to another layout type of their fixture (a copy, or back to the original) in an isolated patch session (bridge 0.29.0) |
| `gma3_image_add` | Put a `.png` / `.jpg` into the Images pool (`Image 3.<n>`): uploaded over the bridge into `gma3_library/media/images`, imported with `Import Image 3.<n> /File`, read back by file name and size (bridge 0.57.0; [tools/bitmaps.md](tools/bitmaps.md)) |
| `gma3_build_bitmap` | Store a Bitmap (pixel mapping) on an image: canvas size, content mode, control values, channels, name, speed master, each read back; `apply` (group) and `store` (preset or cue) are reported but unverified (bridge 0.57.0) |
| `gma3_agenda` | Read-only: the Agenda's entries, whether the agenda runs, and the location twilight times use, with today's dawn, sunrise, sunset and dusk ([docs](tools/agenda.md)) |
| `gma3_bitmaps` | Read-only: bitmaps with their configs and channels, and the Images pool (bridge 0.57.0) |
| `gma3_store_layout` | Build a layout view (Layout pool) from elements (one pool object each, with position, size, label, action, appearance, visibility, text settings) and/or a grid of a range; refuses a taken layout unless `overwrite` (rebuild) or `append`; each Assign must add exactly one element showing its object before its properties are set; everything read back ([tools/layouts.md](tools/layouts.md)) |
| `gma3_layouts` | Read-only: the Layout pool, or one layout's elements with the object each shows and their properties |
| `gma3_dialog` | Read the console's top dialog (title, message, buttons) or press one button by its text, only while the dialog still shows what was read; reports whether it closed (bridge 0.42.0) |

Console feedback (KB-06; needs plugin v0.8.0; read-only, works with Lua and input disabled and while another client
owns input; details in [`tools/feedback.md`](tools/feedback.md)):

| Tool | What it does |
| --- | --- |
| `gma3_feedback` | Observe command text, last command, Blind/Highlight/Solo, Preview mode, a display's Preview bar, shortcut enablement, aggregate MA state, page, selected sequence, executor assignment, fader level and sequence activity; every item has `available`, `value` (null when unavailable, with a reason), `scope`, `source`, `observedAt` and `epoch`; not an atomic snapshot |

Resource `gma3://cheatsheet` holds a command syntax and object model reference.

Object references accept command syntax (`Sequence 1 Cue 3`, `Page 1.201`), dotted paths from a root
(`DataPool.Sequences`, `Patch.Fixtures`), numeric addresses (`14.14.1.7.1`) and the shortcuts `Root`,
`ShowData`, `ShowSettings`, `DataPool`, `MasterPool`, `SelectedSequence`, `CurrentCue`, `Patch`, `Programmer`,
`Selection`, `CurrentExecPage`. Property names are case-insensitive (`Name`, `TrigType`, `FID`); values come back
as the display text the editor shows, and object references are resolved to the referenced object's name.

### Pool usage and truncated listings

`gma3_pool_usage` answers which numbers a show already uses before anything is stored (issue #96). It takes
`pools` (names) and `preset_pools` (numbers), up to 30 per call, and returns compact JSON with one line per pool:

| Pool | Read with | Per pool |
| --- | --- | --- |
| A DataPool pool: `Groups`, `Sequences`, `Macros`, `MAtricks`, `Timecodes`, `Layouts`, ... (any `gma3_pool` name) | `children` on `DataPool.<Pool>` | `stored`, `used` (`"1-11, 5001-5534"`), with `names: true` `names: [[no, name], ...]` |
| `Preset 4`, or `preset_pools: [1, 4, 21]` | `children` on `Preset 4` | the same; `stored` counts the stored presets, not the pool's 1000 slots (its `No` reads `4 (1000)`) |
| `PresetPools` | `DataPool.PresetPools`, then each pool | `presetPools: [[no, name, stored, used], ...]` |
| `Page 2` | `children` on `Page 2` (`No`, `Object`, handles) | the executors with an object: `executors: [[no, class, name], ...]`; `covered` for the numbers a wider executor spans (Width 2 on 180 covers 181, KB-21), never offered as free; `unassigned` for executors without one; `unreadable` for an assignment that could not be read (an invalid handle, or from bridge 0.47.0 an `Object` read that raised), which makes the page incomplete |
| `Pages` | `DataPool.Pages`, then each page by address | `pages: [[no, name, executors used, used], ...]` |

`free: {size, from?}` adds each pool's first free block of `size` numbers from `from` (default 1) up to 9999,
such as `"21-40"`. For a page it stays inside one executor row (101-198, 201-298, 301-390, 401-490) and starts at 101;
an executor without an object counts as free unless a wider executor covers it. An executor's Width that cannot be read makes the page incomplete.
Free blocks need bridge 0.47.0 (the tool asks the bridge's `ping` once per call). An older bridge answers a failed
child enumeration with an empty listing and drops a failed `Object` read, so an existing pool or an occupied executor
could read as free. With an older bridge, or when the version cannot be read, the result carries `unconfirmed` with the
reason, and every pool's `free` is `null` with `freeNote`. `free` is also `null` with `freeNote` when there is no such
block or the read is incomplete. `data_pool` reads another data pool.

Every listing is read page by page (500 children per request) to its end. A failed request, a child enumeration the
console could not make (`enumerationError`), a total that changes between requests or an object without a number
makes that pool `complete: false` with `reason`, keeping what was
read; the call is an error only when no pool could be read at all (a pool whose first page was read is not). Page and executor ranges are refused before any read:
the tool reads a page's executors with `children` on the page, never with `ObjectList` over a range
([above](#page-and-executor-ranges-plugin-v0200)).

A pool object's number is its `index` (its slot in the pool); a page's is its `No`, else its `index`. An executor's
number is its `No` only: its `index` is its position on the page (executor 191 reads index 91), so an executor whose
`No` is missing or failed makes the page incomplete.

From bridge 0.47.0 an item of the `children` and `objects` ops carries `fieldErrors: {<field>: <error>}` for each
requested field whose read raised (the field itself stays absent, as before); an item whose fields were all read has
no `fieldErrors`. Before 0.47.0 such a field was simply absent, like an empty one. A `children` listing (also inside
`object` with `children`) carries `enumerationError` when the console's `Children()` raised; the listing is empty, as
before.

`gma3_objects` and `gma3_list_children` add `truncated: true` and a `note` with the next offset whenever the
returned items stop before `total` (a read of `Macro Thru` stops at the default limit of 500). With `fields`,
`compact: true` drops `addr` and `addrNative` from every item and returns minified JSON.

### Show analysis: preset usage, cue diff, tracking leaks

Three read-only tools (`src/tools/analysis.ts`) analyse what cues store. They use existing bridge ops only, work with
`gma3_lua` disabled and never play, load or select anything:

| Read | Gives |
| --- | --- |
| `children` on `DataPool.Sequences`, then on `Sequence N` (`No` with `asText: false`), page by page | the sequences and their cues in number order; CueZero (`No` 0) and OffCue (no `No`) are left out and the results say so; a cue with a positive `No` is scanned whatever its name |
| `cueContents` on `Sequence N Cue C` (what `gma3_cue_contents` reads) | cue properties (Release, Break, trigger, ...), the sequence's Tracking, each part's number, timing (TrackingDistance included), `OwnDataPresent` and recipe lines with their resolved preset |
| `preset.read` on `Sequence N Cue C Part P` (bridge 0.24.0) | GetPresetData on the part: per fixture and attribute the stored value, phaser steps, fade/delay, `cooked`, and the preset each value references (`absPreset`, `relPreset`, a step's `integrated`) |
| `children` on `DataPool.Pages` and each page (`findReferencesWhere`) | the executors whose object is a sequence with a usage |

A part whose `OwnDataPresent` reads No holds no data and is not read. A part is addressed by command form (its address
holds a negative cue index and does not resolve). No range is ever sent. The stored-data read through `preset.read`
covers hard values too; `gma3_cue_contents` returns them per part (`storedValues`) through the same read
(`src/tools/storedvalues.ts`).

- **`gma3_preset_usage`** `{preset: "4.12"}` lists one row per cue part that references the preset:
  `{sequence, cue, part, cueName, channels, fixtures, attributes, via}`, `via` being `absolute`, `relative`,
  `phaser step`, `cooked` or `recipe line n`, and per sequence the executors that play it (`executors: false` skips
  that). `preset.consoleReferenceCount` is the console's own reference count (its `References` property), for
  comparison only. `{dangling: true}` lists the parts whose data holds an invalid preset handle, saying where (`examples`:
  fixture, attribute and absolute / relative / step) but not which preset it was. Deleting a preset that cue data
  references does NOT leave one: the console keeps the values as plain values with no reference (live onPC 2.5.1,
  [cue-part-data-macos-2.5.1.md](probes/cue-part-data-macos-2.5.1.md)); a preset inside a preset does keep an
  invalid handle (sb-03). A recipe line whose preset text no longer resolves is
  listed too. A recipe line whose preset was deleted reads an empty Values field (sb-05) and cannot be found. Both
  can be asked in one call. `sequences` narrows the scan.
- **`gma3_cue_diff`** `{a: {sequence, cue}, b: {sequence?, cue}}` compares the stored data of two cues, keyed by
  fixture and attribute: `added`, `removed` and `changed` rows with the changed `fields` (`value`, `steps`,
  `stepValues`, `stepRelative`, `stepWidth`, `stepTransition`, `stepAccel`, `stepDecel`, `stepPresets` (the preset of
  each step, in step order), `speed`, `phase`, `measure`, `speedMaster`, `relative`, `preset`, `relPreset`, `fade`, `delay`, `cooked`, `part`,
  and `presetAddr` / `relPresetAddr` / `stepPresetAddrs` when the label is the same but the full address differs, e.g. Preset
  4.12 "Red" of another data pool; the preset lists then add the address),
  the presets only one cue references, the cue properties that differ and per part the timing, command, MIB and recipe
  lines that differ (every recipe property: selection, preset, values, FadeX, DelayX, SpeedX, PhaseX, MAtricks, filter,
  generator, enabled).
  Value rows are paged (`offset`, `limit`, default 200). Tracked values are not part of a cue's data and are not
  compared.
- **`gma3_tracking_leaks`** `{sequence, from?, to?, min_cues?, require_revisit?}` folds tracking from the stored data
  in cue order. The heuristic, as the tool states it: a run starts where a fixture/attribute value is stored and counts
  each later cue it is still effective in. It ends at a cue that stores the attribute again (restated, blocked or
  cooked), at a cue with Release Yes, at a cue with a Break, or at an unread cue. A Break that reads empty, "None" or
  `#FFFFFFFFFFFFFFFF` (how onPC 2.5.1 reads a cue without one) is no Break. A Break's filter or world is not
  evaluated, so the run is counted only up to the cue before it, and `uncertain` says so. A run is a candidate when
  it tracks through at least `min_cues` cues (default 2) and, with `require_revisit` (default true), at least one of
  them stores another attribute of the same (sub)fixture without restating this one. Values stored in a part that has a
  TrackingDistance are excluded and counted; the cue's other parts are not. `notEvaluated` counts the runs cut at a Break and excluded for a
  TrackingDistance, and `uncertain` quotes the texts read for them; with none found but some not evaluated, the summary
  says so instead of "no candidate". A sequence with Tracking off has no leaks. Each candidate has
  `storedIn`, `value`, `trackedThrough`, `lastEffective`, `revisitedIn` and `endedBy`. Candidates are sorted by
  revisits, then by length. A candidate may be intended. Released values stored as such and the wrap-around of a
  looping sequence are not modelled.

Each cue costs one `cueContents` and one `preset.read` per part with data, so scans are bounded: `max_cues` (300 for
usages, 500 for leaks), `max_seconds` (90) and `max_results` (100 rows; the counts stay complete for what was
scanned). The budget is checked before each sequence listing as well as before each cue. A stopped usage scan returns
`next.resume` to pass back as `resume` (`cue: "0.001"` for a sequence not listed yet: from its first cue). A leak scan is narrowed with `from`/`to`.
Values stored before `from` are unknown. `complete: false` with `reasons` covers a budget stop, a failed
`cueContents` or `preset.read`, a part with more than 5000 values (`truncated`), a part without a per-fixture table,
an incomplete or changed listing, an incomplete executor scan, a requested sequence that does not exist and a bridge older than 0.47.0 (listings
cannot be confirmed) or 0.24.0 (no part data). An incomplete result never says "no usage", "no dangling reference"
or "no leaks": its summary says the scan proves nothing for what was not read, and `unread` lists the first 20 cues
or parts that were not read. A call is an error only when nothing could be read (the sequence pool or the sequence),
for a missing preset (use `dangling: true` to find references to deleted presets) and for invalid arguments. The
reply lists one row per line. `data_pool` reads another data pool.

### Build staleness

`npm run build` writes `dist/build-info.json` with a hash of `src/**`, `package-lock.json` and
`tsconfig.json` (plus the git commit, when available). The server compares that hash with the checkout's
current source at startup and on every `gma3_status` call, and reports the result as `server.build`:

| `state` | Meaning | `action` |
| --- | --- | --- |
| `current` | The running build matches the source, or the server runs from TypeScript source (`npm run dev`) | *(none)* |
| `stale` | The source changed after the build (for example a `git pull` without a rebuild), so tools added or changed since then are missing or out of date | `npm ci && npm run build` in the checkout, then restart the MCP client |
| `stale` | `dist` was rebuilt from the current source but the running process still has the old build | Restart the MCP client |
| `unverified` | `dist/build-info.json` is missing (built with plain `tsc`), or no `src/` sits next to the build (package or container install) | `npm run build` when the stamp is missing; otherwise nothing |

When the build is stale at startup, the server's MCP instructions tell the agent so, and to tell the user
instead of working around missing tools with `gma3_lua` or `gma3_command`. The startup log line on stderr
says the same. Changes outside the hashed inputs (docs, the Lua plugin) do not make the build stale. A
build made before this check existed has no stamp and no check, so it cannot report itself.

### Long calls: progress and client timeouts

A big build call (100 recipe cue parts and their cook, a 256-fixture patch, a 64-preset phaser build, a long timecode
show) can run for minutes while the console works. If the client gives up first, the console still finishes: the
answer is lost, not the work (#145). Three things keep that from turning into a resend:

- **Progress.** When the client sends a `progressToken` with `tools/call`, the server sends
  `notifications/progress` while the call runs: one unit per finished batch item (`gma3_store_cues`,
  `gma3_store_recipe_cues` and every list tool), per cooked cue part, per built phaser preset, per timecode track and
  per cue stored in a Preview build, each with a message naming it; and between units a fraction for every bridge
  request, and every 5 s while one request waits for the console (a cook, a patch edit). The value always increases;
  `total` is sent while it is known (a call that writes 72 cue parts and cooks them reports 0..72 of 72, then 72..144
  of 144). Without a token nothing is sent.
- **Bounded requests.** A timecode track's events go to the bridge 100 per request (`TC_EVENTS_PER_REQUEST`), in time
  order. Recipe lines are already a few requests each. A patch edit (`gma3_patch_add`, `_set`, `_remove`, at most 256
  fixtures) stays one request on purpose: the bridge undoes a failed add in the copy and resolves address swaps within
  one request, so it is not split; its reply wait scales with the fixtures and it beats while it waits.
- **Already done.** `gma3_store_recipe_cues` in `replace` mode reads each cue part first; one whose lines (group,
  values, MAtricks, Enabled, the name and selection mode when given, the per-line columns), cue name and note already
  read as the call asks is answered `already done` and nothing is sent for it, so sending the same call again after a
  lost answer does not rewrite it. `append` cannot tell a repeat from a wanted second copy and always writes: use
  `replace` for a build that may be sent again. When an answer is lost on any other tool, read the result
  (`gma3_cue_contents`, `gma3_recipes`, `gma3_patch_list`) before deciding to send again.

Set the client's tool-call timeout for big builds to at least 10 minutes, and let it reset on progress where the
client supports it:

| Client | Setting |
| --- | --- |
| Claude Code | `MCP_TOOL_TIMEOUT=600000` (ms) in the environment the client starts with |
| MCP TypeScript SDK | `client.callTool(params, undefined, { onprogress, resetTimeoutOnProgress: true, timeout: 120000, maxTotalTimeout: 1800000 })` |
| Others | the client's per-tool or request timeout; check whether it resets on `notifications/progress` |

Splitting a build over more, smaller calls (for example 20 cue parts per `gma3_store_recipe_cues` call) also keeps
each answer short.

## Workflow tools

The tools above are thin wrappers over single bridge requests and keep their original responses. The
workflow tools added for fixture programming, cue storage and editing, executor assignment are built on a shared result model (`src/results.ts`) so a client can tell, after every call,
whether to continue, inspect console state, or stop:

```jsonc
{
  "operation": "store_cue",
  "outcome": "succeeded",              // succeeded | failed | partial | unknown
  "summary": "store_cue succeeded. read-back matched.",
  "target": { "sequence": 1, "cue": "2.5" },
  "verification": { "status": "matched" },  // matched | mismatched | unavailable | not_requested
  "steps": [ { "name": "store", "status": "succeeded", "op": "cmd", "command": "Store Sequence 1 Cue 2.5 /NoConfirmation", "feedback": "OK" } ]
}
```

* The result is serialised answer first, because MCP clients shorten a long result by cutting out its middle:
  `operation`, `outcome`, `summary`, then `failure` when a step failed or got no reply (`{step, status, op?, error?}`
  of the first such step), `warnings` / `validationErrors`, the fields with plain values (`committed`,
  `copyLeftOpen`, ...), `target`, `verification`, the other structured fields, and `steps` last. The fields are the
  same as before; only `failure` is new, and it repeats the step's own data.

* Recognised negative command-line feedback (`Syntax Error`, `Illegal Command`, `... does not exist`, ...) is a
  failure. Feedback the server does not recognise makes the step `unknown`; it is never assumed to be success.
* A transport error after a request was dispatched (timeout, dropped connection) makes the step `unknown`. The
  command may have executed, so nothing is retried and nothing falls back to OSC.
* Multi-step operations stop at the first failed or unknown step; the remaining steps are reported as
  `skipped`. An operation with some steps done and one not is `partial`.
* Any outcome other than `succeeded`, and any `mismatched` read-back, is returned as an MCP tool error with the
  full result in the error text.
* Results are compact JSON, without indentation (every tool; the 2-space indentation more than doubled a large
  result, #100).
* The batch patch tools (`gma3_patch_set`, `gma3_patch_add` with `count` above 1, `gma3_patch_move`,
  `gma3_patch_retype`, `gma3_assign_cell_layout` and `gma3_place_fixtures`) return a compact form on a clean success
  (outcome `succeeded`, read-back `matched` or `not_requested`): `items` with one entry per fixture, its `fid` and
  `[before, after]` of the fields the call changed (`gma3_patch_add`: each new fixture's `name` and `address`;
  `gma3_place_fixtures`: the pose it now has), the steps with their names and statuses but without their `detail`,
  the verification without `expected` and `actual`, and no per-fixture state dumps (`before`, `after`, `fixtures`);
  `detailHint` says what `detail: true` adds. Anything else (a failure, a mismatch, an unknown or unavailable
  read-back) is returned whole, and `detail: true` returns the whole result on a success too. Renaming 88 fixtures
  went from 171 KB to about 6 KB; placing 93 fixtures from 214 KB to about 18 KB, most of it `restore`, which stays
  because `Oops` does not undo positions:

  ```jsonc
  {
    "operation": "patch_set", "target": { "edits": 88 }, "outcome": "succeeded",
    "verification": { "status": "matched", "checked": "each edited fixture's patch address and/or name" },
    "steps": [ { "name": "check_state", "status": "succeeded", "kind": "read", "op": "patch.state" }, ... ],
    "committed": true, "copyLeftOpen": false,
    "items": [ { "fid": 1001, "name": ["MHPar06 1", "Halloween Spot 01 SL"] }, ... ],
    "detailHint": "detail: true returns the edits, every step's detail, the fixtures before and the read-back rows"
  }
  ```
* Inputs are validated before anything is sent (finite numbers, zero accepted as a deliberate value, cue numbers
  with up to three decimals, mutually exclusive options). Object names may not contain any of
  `\ " $ & * ? , . ; ^ { } | ~`: onPC 2.5.1 silently removes those characters from a name whether it arrives
  through `Label` or through the Lua `Set("Name")` API (verified live; "Look 2.5" becomes "Look 25"), so the tools
  refuse such names rather than store something different from what was asked.
* Mutations issued by this server, including the existing `gma3_command`, `gma3_set_property`, `gma3_playback`,
  `gma3_set_fader` and `gma3_lua` (a script may call `Cmd()` or `Set()`, so it is never treated as read-only),
  are serialised by one lock so a multi-command workflow is not interleaved with another tool call. Each
  workflow holds the lock from its first command through its read-back. This orders only this process's own
  requests: it does not isolate anything from another console operator or another MCP server or client.

Per-tool documentation (commands sent, selection and programmer impact, what is and is not verified, live test
procedure) is in [`tools/`](tools/).

Console behaviour the tools were adjusted to after the live run on onPC 2.5.1.0 (plugin v0.3.0, Lua execution
disabled, disposable show):

* A cue's name is the name of its Part 0. `Set("Name")` on the cue object is ignored; the tools set it on the part.
* `CueFade` and `CueDelay` are composite display properties ("3.00 / 1.50"). Writes go to `CueInFade`,
  `CueOutFade`, `CueInDelay` and `CueOutDelay`, and read-back compares those.
* An executor has no label of its own: `Label Page 90.201 "x"` renames the assigned sequence, and the executor
  shows that name. `gma3_label_executor` is documented accordingly.
* Entering `Fixture 1 Thru 5` adds to the selection while no values are active and replaces it once values are
  active, as the manual says; `gma3_select` has `clear_first` for a deterministic result.
* DMX output reads return `null` with a `granted: false` limitation while the universe is not granted to this
  onPC (no output license), rather than zeros.
* Programmer values read through the `programmer` op are percent of the attribute range (Pan 10° on a
  −225..225° fixture reads 52.22 %); the fixture setters convert the value they sent through each fixture's
  own range before comparing. A fixture without the attribute simply has no row, which the setters report as
  a mismatch. A selected compound fixture is listed only as its parent while its values sit on the cells.

Verified against grandMA3 onPC 2.5.1.0 on macOS (its Lua engine reports Lua 5.5).

## Bridge protocol

One JSON document per line over TCP.

```
→ {"id":"1","op":"cmd","args":{"command":"Go+ Sequence 1"}}
← {"id":"1","ok":true,"result":{"command":"Go+ Sequence 1","feedback":"OK"}}
```

Ops: `ping`, `cmd`, `lua`, `object`, `children`, `objects`, `dump`, `set`, `setfader`, `getfader`,
`executor`, `executors`, `api`, `stop`, and since plugin v0.3.0 the read-only inspection ops `fixtureAttributes`,
`programmer`, `fixtureOutput`, `dmx`, `cueContents` (arguments and result shapes in
[docs/tools/inspection.md](tools/inspection.md#bridge-protocol-additions)), and since v0.4.0 the read-only
`modules` op (loaded [console interaction modules](modules.md), their versions, errors and instance status;
`ping` carries the same summary under `modules`), and since v0.5.0 the owned input session ops `input.open`,
`input.renew`, `input.close`, `input.press`, `input.tap`, `input.release`, `input.releaseAll`, `input.recover`,
`input.status` and the fake-backend test control `input.fake` (below), since v0.6.0 `input.combo` (below), and since
v0.7.0 the interaction and sequence ops `input.begin`, `input.extend`, `input.end`, `input.sequence`,
`input.sequence.status`, `input.sequence.abort` ([below](#interactions-admission-text-and-sequences-plugin-v070-kb-05)), and since
v0.8.0 the read-only feedback ops `feedback.describe` and `feedback.read` ([below](#console-feedback-plugin-v080-kb-06)), v0.13.0 `feedback.context`, `feedback.watch` and `feedback.unwatch` ([below](#control-context-plugin-v0130-kb-17)), and v0.14.0 the continuous-control ops `control.bind`, `control.open`, `control.renew`, `control.close`, `control.submit`, `control.status` and `control.recover` ([below](#continuous-control-plugin-v0140-kb-18)), and v0.19.0 the patch ops: reads `patch.state`, `patch.types`, `patch.list`, `patch.check`, `patch.collections` and `patch.fingerprint`, and the guarded, `exclusive`-only `patch.enter`, `patch.add`, `patch.set`, `patch.remove` and `patch.commit` ([tools/patch.md](tools/patch.md)), and since v0.20.0 the page/executor range guard on every op that takes an object reference ([below](#page-and-executor-ranges-plugin-v0200)), and since v0.21.0 the read-only selection-grid ops `group.read` and `selection.grid` ([below](#selection-grid-reads-plugin-v0210-sb-02)), and since v0.22.0 the read-only preset ops `preset.read` and `preset.context` ([below](#preset-reads-plugin-v0220-sb-03)), and since v0.23.0 the programmer's environment and the phaser layers of programmer and preset steps ([below](#phaser-layers-plugin-v0230-sb-04)), and since v0.24.0 cue-part data with cooked flags in `preset.read` ([below](#cue-part-data-plugin-v0240-sb-05)), and since v0.48.0 the read-only `patch.stages` and the guarded, `exclusive`-only `patch.stageEdit`, with `patch.fingerprint`'s `excludeStages` and `bareStages` ([tools/patch.md](tools/patch.md#gma3_patch_stages)), and since v0.58.0 `patch.check`'s `ranges` (FIDs and DMX ranges of fixtures not in the show yet, [tools/mvr.md](tools/mvr.md)). See
[`plugin/gma3_mcp_bridge.lua`](../plugin/gma3_mcp_bridge.lua).

Error replies are `{"id", "ok": false, "error": "[code] message"}`; since v0.7.0 they also carry `code` (the bracketed
code, when there is one) and, for errors the input module reported as tables, `detail` (the structured error: owner
and remaining lease of a busy lock, the keys a combo pressed before it failed and their rollback, the unresolved hold
of a press that raised). The TypeScript `BridgeError` keeps both as `code` and `detail`.

`ping` reports the Lua execution policy as `lua: {enabled, maxMs, maxSteps, bounded}`. The `lua` op is
refused with an error while `enabled` is false; its optional `maxMs` / `maxSteps` args can only tighten the
console's budget, never loosen it.

### Page and executor ranges (plugin v0.20.0)

On onPC 2.5.1, `ObjectList` over an executor range (`Page 1.180 Thru 1.181`, empty or assigned executors alike) never returns: the console's DataBase
task hangs (`onpc/temp/watchdog_status` reads `DataBase;Graphics;`), the UI stops reacting and onPC has to be quit and
relaunched, losing unsaved show changes. The bridge cannot interrupt a C call. Since v0.20.0 every op that takes an
object reference (`object`, `children`, `objects`, `dump`, `set`, `setfader`, `getfader` and the inspection ops) checks
the reference first:

* No `Page`/`Executor` keyword (shortcuts `P`, `Ex` and longer prefixes count), or no list operator (`Thru`/`T`, `+`,
  `-`): sent to `ObjectList` unchanged. `Page 1.180` (one empty executor reads nil, "no object found") and
  `Sequence 9000 Thru 9001` are verified safe.
* `Page P.E Thru P.E2`, `Page P Thru P2` and `+` lists of those terms (pages and executors not mixed, an executor
  range on one page, every number 1–9999): expanded into single `Page P` / `Page P.E` lookups, in the given order,
  duplicates once, at most 1000 objects. Empty executors and missing pages are skipped, so the result matches what the range names that exists;
  a covered executor comes back as its `Proxy` handle like the single lookup returns it.
* Any other form with a Page/Executor keyword and a list operator is refused with `[unsafe-range]` before any console
  call: open ranges (`Page Thru`, `Page 1.180 Thru`), ranges across pages, `Executor`/`Exec` lists (they follow the
  user's current page), `-`, names, deeper addresses, numbers outside 1–9999, more than 1000 objects, and the `*`
  wildcard in any form (`Page 1.*`, `Executor *`, `Page "LOS*"`), even without a list operator. Read a page's executors with
  `gma3_list_children` on `Page P` instead.

The guard does not cover `gma3_lua`: a script that calls `ObjectList` with an executor range still hangs the console.
Evidence: [probes/objectlist-hang-macos-2.5.1.md](probes/objectlist-hang-macos-2.5.1.md).

### Recipe-line ranges (plugin v0.60.0)

`Sequence 22 Cue 9 + 156 + 281.1 + 282.001 Part 0.1 Thru 0.9` froze onPC 2.5.1.1 on 2026-12-25 (macOS) with the same signs as
the executor ranges above (`watchdog_status` `DataBase;Graphics;`, no answer from the bridge). Which part of the request hangs was
not isolated; `Cue 2 + 21 + ... Part 0.Thru` answers normally. The same ops therefore refuse, with `[unsafe-range]` and before
any console call, every range or list that uses a `part.line` number (`Part 0.1 Thru 0.9`, `Part 0.1 + 0.2`). Use
`Part 0.Thru` for all lines, a single `Part 0.3`, or `gma3_list_children` on `Sequence S Cue C Part 0`. `gma3_command` and
`gma3_lua` are not covered.

### Preset ranges (plugin v0.46.0)

On onPC 2.5.1, `ObjectList` answers an empty list, without an error, for a preset range whose end names the pool
(`Preset 4.1 Thru 4.3`) and for a `+` list of presets (`Preset 4.1 + 4.2`). The console's own range form
`Preset 4.1 Thru 3` and a single `Preset 4.2` resolve (live 2026-10-25, #99). Since v0.46.0 the same ops expand
`Preset P.N Thru P.M` and `+` lists of `P.N` terms and such ranges (across pools in a list; an unqualified range end
stays in its pool) into single `Preset P.N` lookups, in the given order, duplicates once, at most 1000 presets, pools 1–999,
presets 1–9999. Empty slots are skipped. A range across pools (`Preset 4.1 Thru 5.3`) is refused before any lookup.
Every other form (`Preset 4.1 Thru 3`, a single preset, names, `*`, open ranges, a bare number after `+`) goes to `ObjectList`
unchanged. An older bridge returns nothing for the qualified forms; write `Preset 4.1 Thru 20` there.

### Selection-grid reads (plugin v0.21.0, SB-02)

A group keeps its fixtures and their selection-grid cells in `SelectionData`, a Lua table the `object` / `objects` ops
render as `""`. Two read-only ops (not guarded, usable with Lua disabled) expose it and the live selection:

* `group.read {ref}` (a group, e.g. `"Group 5"`): `{ref, addr, no, name, lock, preserveGridPositions, count,
  truncated, unreadable, items}`; `lock` and `preserveGridPositions` in the edit role (`""` = unlocked). Each item is
  `{sfIndex, fixture, fid, path, addr, name, x, y, z}` in the stored order (patch order on 2.5.1). `fixture` is the
  item's own FID, otherwise `path`; `path` is the dotted id from the nearest ancestor with a FID (`"501.1"`; also for a
  cell with its own FID, and `"4.1"` for fixture 401 inside grouping fixture 4); `addr` is the console address, the
  stable identity. `fixture` is `null` when neither exists. An entry that
  is not an item is `{unreadable: true}`, never dropped. A non-group is `[not-group]`; SelectionData that is not a
  table is `[unreadable]`. Nothing is selected.
* `selection.grid {}`: `{count, truncated, items}` for the current selection in selection order, with the cells
  `SelectionFirst` / `SelectionNext` report (MAtricks-transformed while MAtricks is active). A failing
  `SelectionFirst` / `SelectionNext` is `[unreadable]`, never an empty selection.

Both stop at 10000 items (`truncated: true`). Tools: [tools/groups.md](tools/groups.md).

### Preset reads (plugin v0.22.0, SB-03)

Two read-only ops (not guarded, usable with Lua disabled):

* `preset.read {ref, typesFor?}` (a preset, e.g. `"Preset 4.12"`, or its numeric address): `{ref, addr, addrNative,
  no, name, pool: {no, name}, presetMode, storedData, featureGroup, lock, maxDepth, hasMAtricks, magic, inputFilter,
  referencedBy, dependencies, dependenciesReadable, rows, count, truncated, types?}`. Each row comes from
  `GetPresetData(..).by_fixtures`: `{fixture (the FID or dotted cell key), attribute, sfIndex, uiChannel, fixtureType,
  mode (selective | global | universal), hasAbsolute, hasRelative, value, valueRaw, relative, fade, delay, speed,
  phase, stepCount, steps?, absPreset?, relPreset?}`, sorted by subfixture index; `absPreset` / `relPreset` and each
  dependency are `{valid, addr, addrNative, name, no, pool, poolName}`, or `{valid: false}` for a deleted source;
  dependencies also carry `contentCrc`. `typesFor: [subfixture index, ...]` returns `types` with the fixture type each
  of those subfixtures gets in the rows (a cell takes its fixture's). A non-preset is `[not-preset]`; unreadable preset
  data is `[unreadable]`, never an empty preset. At most 5000 rows.
* `preset.context {pool?}`: `{preferences, preferencesReadable, pool?}`: the operator's StorePreferences (StoreMode,
  StoreSource, ChannelFilter, StoreLook, PresetMode, PresetInputFilter, StoreEmbedded, StoreMAtricks, KeepActivation,
  UpdateModePresets, UpdatePresetMode, UpdateInputFilter, GridMergeMode, RecipeStoreMode, CueOnly, TrackingShield) in
  the edit role and, with `pool`, `{no, exists, name, presetMode, inputFilter}`.

A named store (`gma3_store_preset`, `gma3_build_phaser`) also lists the target pool with the base `children` op
(`ref: "Preset <pool>"`, fields `No` and `Name`), once per pool and call: the console keeps names unique within a pool
and stores a taken name as `"<name>#2"`, so a name another preset has is refused before the store (#102).
`gma3_store_group`, `gma3_configure_matricks`, `gma3_store_macro` and `gma3_store_cues` (`sequence_name`) list
`DataPool.Groups`, `DataPool.MAtricks`, `DataPool.Macros` and `DataPool.Sequences` the same way. For those pools the
console's handling of a duplicate name is not verified; a duplicate is refused anyway, because it makes every lookup by
name ambiguous. A listing with `enumerationError`, or an item with `No` or `Name` in `fieldErrors` (bridge 0.47.0),
counts as unreadable, never as a pool without that name. No bridge change.

Tools: [tools/presets.md](tools/presets.md).

### Phaser layers (plugin v0.23.0, SB-04)

Extensions of existing read ops (no new op):

* `programmer`: the result carries `environment`, the user environment the programmer belongs to (`"Normal"`, or
  `"Preview"` with its own programmer). Each row's `phaser` adds `speedMaster` (0-based) and `gridPosMatricks` (the
  MAtricks-transformed grid position) to `fade`, `delay`, `speed` (Hz), `phase` (degrees), `measure` (×100) and
  `gridPos`.
* `preset.read`: rows add `measure` and `speedMaster`; every step of a multi-step row lists `accel`, `decel`,
  `accelType`, `decelType`, `trans`, `width` (absent = console default: width/trans 100, accel/decel 0) and
  `integrated`, the preset the step calls (`{valid, addr, addrNative, name, no, pool}`).

Tools: [tools/phasers.md](tools/phasers.md).

### Cue part data (plugin v0.24.0, SB-05)

`preset.read` also accepts a cue part (`"Sequence S Cue C Part P"`): `GetPresetData` reads it like a preset. The result
carries `class` (`"Preset"` or `"Part"`), and every row has `cooked` (true when the value came from a recipe,
`mask_cooked` non-zero; 511 on 2.5.1). Recipe lines themselves are read and written with `children` / `objects`
(`asText: false` for their Selection, Values, MAtricks and Filter handles) and `set`. Tools:
[tools/recipes.md](tools/recipes.md).

### Edit Recipe mode (plugin v0.52.0; v0.52.1)

- `recipe.editState` (read-only) → `{environment, editing, editingRaw, partZeroLines: [{index, class, name}], partZero, modal, modalError?, lastCommand}`: the current environment's `RecipeEditor.RecipeEditing`, the recipe lines in the programmer's Part Zero, the top dialog. A programmer without a Part Zero (seen live with phaser values in it) reads `partZero: false` and no line; before v0.52.1 it was an error (`no-part-zero`).
- `recipe.editBegin {target, exclusive: true}` queues `EditRecipe <target>` with `CmdIndirect` (target `Preset P.N` or `Sequence S Cue C Part P` only). Refused (`not-exclusive`, `bad-args`, `modal-unknown`, `modal-open`, `editing-on`, `part-zero-busy`) before anything is queued. Queued, because "Update last object?" opened by a `Cmd()` on the plugin thread stalls the bridge; the server polls `recipe.editState`.
- `recipe.editEnd {exclusive: true}` queues the `EditRecipe` toggle, only while the mode reads on (`editing-off` otherwise) and no dialog is open.

### Timecode shows (plugin v0.25.0, SB-08)

Timecode events have no command-line address, so two ops reach them (evidence:
[sb-08-timecode-macos-2.5.1.md](probes/sb-08-timecode-macos-2.5.1.md)):

- `timecode.read` `{timecode, maxEvents?}` (read-only): `settings` (Name, Cursor, Duration, RawDuration, LoopMode, LoopCount,
  TCSlot, OffsetTCSlot, AutoStart, AutoStop, SwitchOff, Goto, AssertPrevEvents, PlaybackAndRecord, RestartOption,
  FrameReadout, TimeDisplayFormat, Lock), `playing`, and flat lists:
  - `groups`;
  - `tracks` with `target` (class, addr, name, no);
  - `ranges`;
  - `subtracks` with their class;
  - `events`, each with `group`, `track`, `range`, `subtrack` and `index` (storage order), `raw` (seconds × 2^24),
    `time`, `token`, `status`, `cue` (addr, no ×1000, sequence) and `executeCommand`.

  `eventCount` and `truncated` (more than `maxEvents`, default and maximum 5000) report completeness. The lists are
  flat because replies nest at most six levels.
- `timecode.edit` `{timecode, action, ...}` (mutating, refused with `[busy]` like `cmd`). Each structural step is its
  own request, because the console creates a group's track and a track's range on the next frame:
  - `add_group`;
  - `add_track {group}`;
  - `set_target {group, track, target: "Sequence N"}` (sequences only in this release);
  - `add_events {group, track, range?, events: [{raw, token, status?, cue?: "Sequence S Cue C"}]}`. It appends in
    the given order to the range's command subtrack, created on first use. That needs the target to be set in an
    earlier request (`[not-ready]` otherwise). Every event is validated before the first is appended.

  Target and cue references go through the bridge's guarded object lookup, so an executor range is expanded or refused
  (`[unsafe-range]`) and never reaches `ObjectList`.

  Nothing plays, records or selects. Tools: [tools/timecode.md](tools/timecode.md).

### Owned input sessions (plugin v0.5.0, KB-03)

Owned input is a separate per-start opt-in (`Plugin "gma3_mcp_bridge" "input=keyboard"`, `input=quickey` (v0.10.0,
KB-13: the owned-Quickey backend through the KB-12 bank; holds report `target = {page, executor, quickeyIndex, code}`),
`input=mixed` (v0.12.0, KB-15: the Quickey and keyboard parts on one instance; holds report the part as `backend`, `input.route` reports `dispatchBackend`, and a press that would put a Quickey and a PC key down at once or change the shortcut mode while a Quickey is down is refused `unqualified-mix`),
`input=fake`, or `input=off`); `ping` reports it as `input: {enabled, backend, sessions, holds, unresolved, unresolvedFromPreviousRun, bank, modeChange, retained, quarantined}` (the last three since v0.11.0, KB-14: a temporary keyboard-shortcut mode change in progress or unresolved, see [modules.md](modules.md))
(`bank` since v0.9.0: `{provisioned, id, state, codes, qualified, problems}` of the KB-12 Quickey bank, or `{provisioned: false, kept}` for a record awaiting re-verification; `input.status.status.bank` has the full report).
The **keyboard backend** (v0.6.0, KB-04) presses real console keys through `Keyboard()`; the **fake backend**
records events and simulates aggregate key state, and nothing reaches a console key. A switch between them is
refused while ownership records exist and leaves the previous policy intact.

A session belongs to the TCP connection that opened it (`input.open {leaseMs?, label?}`; the id is derived
from the connection and never taken from a request), so another connection cannot release or renew it.
`input.press {key | pcKey, shift?, ctrl?, alt?, numlock?, display?, executor?, maxHoldMs?, exclusive?}`,
`input.tap {..., holdMs?}` and `input.combo {keys: [spec, ...], holdMs?}` need input enabled; `input.release {hold | key | pcKey...}`, `input.releaseAll`,
`input.recover` (own session only), `input.close` and the read-only `input.status` stay available while input
is disabled, because they are the recovery path. Errors carry a bracketed code: `[no-session]`, `[conflict]`
(with the owning session), `[not-owner]`, `[lease-expired]`, `[route-changed]` (naming the key, the original tuple and
the mismatch), `[unsupported]`, `[capacity]`, `[exclusive-hold]`, `[exclusive-refused]`, `[press-failed]`,
`[input-disabled]`, `[stopping]`. Hold reports carry `backend`, `pressOutcome` and `releaseOutcome`
(`scheduled`/`dispatched`/`confirmed`/`unresolved`; a `Keyboard()` release is `dispatched`, never `confirmed`) and,
for MA, `pressReadback`/`releaseReadback` with the bounded aggregate MASTATE readback (`observed`/`inconclusive`).
A tap's response means press dispatched and release scheduled. `exclusive: true` is the long-press: while it is
held every new press from every connection is `[exclusive-hold]`; it is `[exclusive-refused]` while any other record
exists. `input.combo` preflights every key before the first event, presses in order and releases newest first. A disconnect, lease expiry, `input=off`, `stop` and `Cleanup` attempt to
release what a session holds; a release that fails or cannot be confirmed is kept as an unresolved record,
survives a bridge restart and is cleared only by the operator's console-side
`Plugin "gma3_mcp_bridge" "input recover"` (or the owner's `input.recover`). At the next start the kept
records are adopted before any input is admitted, so their keys are reserved (`[conflict]` naming the
`previous-run` session) until the operator recovers them; `ping.input.unresolvedFromPreviousRun` counts only
records the instance could not take. A module that raises in `service()` is detached only after input is
disabled, every held key got a release attempt and the unresolved records were kept. `input=off` keeps the
attached backend, so `input recover` still releases then; only on an instance that never had a backend
attached (the default after a restart) can it dispatch nothing: it says so, the records stay reserved and
unresolved, and a later `input recover` after `input=fake` releases them. `input.status` never releases
anything. Since v0.6.0 the records carry their backend: `input recover` on an instance without a backend attaches the
records' own backend (keyboard or fake) for cleanup only, input stays disabled, and a record is never released through
another backend. `input.fake {action}` (fake backend only) stages `failRelease`/`failPress` (`pcKey`, `sticky`,
`error`), `clearFailures`, `confirm` (`mode`), `physicalRelease`/`physicalPress` (`pcKey`) and returns the
event log; see [docs/modules.md](modules.md) for the ownership and release semantics.

### Interactions, admission, text and sequences (plugin v0.7.0, KB-05)

An **interaction** is a leased ownership token of one session. `input.begin {leaseMs?, label?}` opens the
connection's session on demand and returns `{interaction: {id, session, leaseMs, expiresAt, remainingMs, state},
session}`; it is refused `[busy]` while another interaction is open, a sequence runs or any key is held, and
`[input-disabled]` while input is off. `input.extend {interaction, leaseMs?}` moves the deadline (the session lease
is extended to cover it; nothing is injected). `input.end {interaction}` aborts the interaction's sequence, releases
its holds newest first and reports `released`/`unresolved`; ending twice is harmless (`alreadyEnded`). An
interaction is never resumed: an id that ended, expired or belonged to a closed connection is `[no-interaction]`,
another connection's id `[not-owner]`.

`input.press`, `input.tap` and `input.combo` accept `interaction`. A standalone hold (`input.press`, `input.combo`
without `holdMs`) needs it (`[interaction-required]`); a bounded tap or chord tap may run without one while the
instance is quiet. While an interaction is open, every call of its session must carry its id (otherwise `[busy]`,
"pass its id"), so callers sharing one connection cannot act on each other's holds; a running sequence refuses
every other input (`[busy]`, reason `sequence`), and a key held by another session refuses new input from everyone
else (`[busy]`, reason `hold`). Exclusive long-press and route-change refusals keep their precedence.

**Admission across connections.** While the module reports itself busy (an open interaction, a running sequence, a
held key or an unresolved release record, of any connection), the bridge refuses every show- and console-mutating op
(`cmd`, `set`, `setfader`, `lua`, `undo.open`, non-preview `undo.undo`, the mutating `patch.*` ops, `bitmap.set`,
`bitmap.imageName`, `dmx.set`/`addEntry`/`removeEntry`, `vars.set`/`delete`, `tags.protect`, `show.save`/`answer`/`load`,
`dialog.press`, `recipe.editBegin`/`editEnd`, `osc.set`/`addLine`/`removeLine`, and `timecode.edit`) from **every** connection with
`[busy]` (`detail.reason`, `owner`, `interaction`/`sequence`/`hold`, `remainingMs`) instead of running them into a
changed context. `ping.input` reports `busy`, `interaction` and `sequence`. Reads, cleanup (`stop`, `undo.close`),
disk-only file uploads (`patch.libraryAdd`), `input.status`, `input.sequence.status`, and the owner's `input.release`,
`input.releaseAll`, `input.recover`, `input.end` and `input.close` are never guarded. An unresolved record (reason
`unresolved`) keeps the bridge busy until a recover resolves it, because the key may still be down. Before bridge
0.59.0 `undo.open`, `patch.cellLayoutWrite`/`layoutCopy`/`retype`, `dmx.*`, `vars.*`, `show.save`/`answer` and `osc.*`
were not guarded.

The refusal comes before the op runs, so the server may send the same request again. A call that has not changed
anything yet does not wait: it reports `[busy]`. Once it has, the steps that finish or undo its work wait up to 15 s
for the owner (`src/busy.ts`): the remaining writes of `gma3_configure_osc`, `gma3_configure_dmx_output` (each sent only
if the configuration is still the one the call read, with its own writes) and `gma3_configure_tempo_sync`, the marker's deletion in
`gma3_test_osc_input`, the confirmation in `gma3_save_show`, and the Cancel of `gma3_patch_move` and
`gma3_edit_phaser_recipe`. A request whose reply was lost is still never resent.

`input.sequence {steps, interaction?, leaseMs?, label?}` validates every step before the first event and returns
the sequence report (`id`, `state` `running`/`completed`/`failed`/`aborted`, `index`, `counts`, `events`,
`cleanup`, `estimateMs`); the loop then runs it. Steps: `{kind: "tap", key|pcKey+modifiers, holdMs?, exclusive?,
executor?, display?}`, `{kind: "press", ...}`, `{kind: "release", key|pcKey...}` (a key an earlier step pressed or
the session holds), `{kind: "combo", keys: [...], holdMs?}`, `{kind: "text", text, context: "command-line"|
"text-field", acknowledgeFocus?, display?}`, `{kind: "wait", ms}`; at most 16 steps, about 30 s of holds, waits
and typing; hold durations, `exclusive` flags and `maxHoldMs` of every key (combo constituents included) are checked in
this preflight, and a `text-field` text step may not be followed by a PLEASE/Enter step. Each event ends `completed`, `failed`, `uncertain` (a dispatch raised or a release stayed unresolved),
`unattempted` or `aborted`, with `pressOutcome`/`releaseOutcome`, `typed`/`remaining` and `readback`
(`observed`/`inconclusive`/`unavailable`/`pending`) where applicable. A failure stops the sequence, releases what it
pressed (newest first; `cleanup`) and ends an interaction begun for it; nothing is replayed. `input.sequence.status
{sequence}` is read-only for anyone (the last 8 finished reports are kept); `input.sequence.abort {sequence}` is the
owner's abort. Without `interaction` a sequence begins and ends its own interaction (`autoInteraction`); with one, the
remaining lease must cover the estimate (`[lease-too-short]`).

**Text** is UTF-8 iterated by code point (`utf8.codes`), at most 256 characters, with newline, carriage return,
tab, other C0/C1 controls, DEL and the line/paragraph separators refused (`[bad-argument]`); nothing is normalised
and nothing ever presses Enter. Every text step needs `acknowledgeFocus: true` (`[focus-unverified]`: the receiving
element is not observable). `command-line` additionally needs `KEYBOARDSHORTCUTSACTIVE` read as `false`
(`[unsupported]` otherwise, never toggled) and a readable `CmdObj().cmdtext` (`[unsupported]` otherwise, rechecked
before every chunk), and is read back from `CmdObj().cmdtext` within `readbackMs`: `observed`
completes the step, an inconclusive readback leaves it `uncertain` (`text-unverified`) and stops the sequence;
`text-field` has readback `unavailable`. Text is refused while an exclusive hold or a route mismatch exists
(`[exclusive-hold]`, `[route-changed]`). Characters go out as `Keyboard(display, 'char', <character>)`, 8 per loop
iteration, with the enablement, exclusive hold and held-key routes rechecked between chunks: a change stops typing
(`uncertain` with `context-changed`/`exclusive-hold`/`route-changed`, `typed`/`remaining` reported); a `char` call
that raises leaves the event `uncertain` at `uncertainChar`.

### Console feedback (plugin v0.8.0, KB-06)

`feedback.describe` lists the feedback module's readers (name, scope, source, parameters, notes, the `executorActive`
alias) with the instance status. `feedback.read {items?, readers?, display?, displays?, executors?, sequences?,
tokens?, all?}` expands the request in the module (`items` are reader names or `{name, params}`; `readers` names
parameterless readers, `previewBar` once per display; `executors` become one `executor` and one `fader` item per token
each, `sequences` one `sequenceActive` item each; `all` adds every parameterless reader) and reads the items one after
another, at most 64 per request and 32 executors/sequences (the rest is a `limitations` entry, never read). The reply
is `{observedAt, epoch, atomic:false, identity {showFile, user, profile}, invalidated?, items[], count, truncated,
limitations[], bridgeVersion, module}`; each item `{name, key, scope, source, params?, available, value?, reason? |
error?, observedAt, epoch, note?, alias?}`. The epoch starts at 1 at every bridge start and increments when the
identity changed since the previous check (at most once per second; `invalidated` names the change on that reply).
Neither op is guarded by the input admission, needs Lua, opens an input session or changes console state; an
empty request is `[no-items]`, a bridge without the module `[no-feedback]`.

### Control context (plugin v0.13.0, KB-17)

`feedback.context {display?, executors?, allExecutors?, cached?}` returns the feedback module's
`contextSnapshot()` ([modules](modules.md#control-context-and-binding-snapshots-gma3_mcp_feedback-030-kb-17)): identity (show
file, user, profile, data pool), the authoritative display (`display` requested, else the configured display 1; a
display without an encoder bar is unavailable and never replaced), the encoder bank/page/context, the ordered slots
with attribute identity, label, unit, readout, resolution, layer, availability and programmer value state, one target
per listed executor (`allExecutors` adds every assigned executor of the current page, bounded) with its configured
functions, the configured fader function's level, activity, appearance and `playbackTarget` (a Quickey or an executor
reserved by this bridge's KB-12 bank is never one), plus `generation`/`generationChanged`: the generation moves when an
input's meaning changed, never for a value or level alone. `cached = true` serves the snapshot from the observations the
plugin loop keeps for the spec given to `feedback.watch {display?, executors?}` (no read happens; items not yet observed
are unavailable and no generation is claimed), `feedback.unwatch {}` stops that. Read-only, never guarded by the input
admission, usable with Lua disabled; malformed arguments are `[bad-args]`, a feedback module older than 0.3.0 `[no-feedback]`.
Since v0.17.0 (KB-21, feedback 0.5.0) `executorPage` binds the listed executors to that page explicitly (read through
`ObjectList("Page P.E")` whatever page the console shows; `executorMode = "page"`, `executorSpecPage`; a page that does
not exist is `pageMissing` and nothing creates it) and every target carries `pool`, `page`, `mode`, `width`,
`expanded`/`coveredBy` (an expanded assignment covers the following numbers of its row: not separate playbacks); without
`executorPage` the executors follow the user's page as before. `[no-feedback]` on a module without explicit pages.
With feedback 0.6.0 (KB-23) every attribute slot also carries `featureGroup`, `featureName`, `activationGroup` (names
from the definition's own path text) and the definition's `Color` as `colorR/G/B/A` with `colorDefined` (or
`colorUnavailable`), and every assigned executor's `appearance` carries `r, g, b, a, format` (or `rgbaUnavailable`):
the verified metadata a surface lights its controls from ([modules](modules.md#parameter-colours-and-playback-feedback-gma3_mcp_feedback-060-kb-23)). Neither is part of the generation.

### Continuous control (plugin v0.14.0, KB-18)

The `gma3_mcp_control` module ([modules](modules.md#continuous-control-admission-gma3_mcp_control-010-kb-18)) behind
the `control.*` ops is OFF until the operator enables it (`Plugin "gma3_mcp_bridge" "control=fake"` or, since v0.15.0,
`"control=console"`; `control=off`, `control status`, `control recover` as for input). On the fake backend intents are
recorded and nothing moves on the console; on the console backend (KB-19, control 0.2.0, feedback 0.4.0) relative
motion on an attribute slot is applied as `Attribute "<name>" At +/- <detents x step>` for the selection (Percent /
PercentFine readout: 1 per Coarse detent; Physical: the attribute's range / 120 in physical units; Fine a tenth; a
`fine` event a tenth again); since v0.16.0 (KB-20, control 0.3.0) a strip **touch** on an attribute slot is a hold
(the bridge is `[busy]` with it, the slot is the session's, nothing is issued) and a strip **position** is
`Attribute "<name>" At <value>` over the verified travel (Percent 0..100, Physical `physicalFrom..physicalTo` in physical
units), refused `mixed-values` while the selection's values disagree and `values-incomplete` while they were not completely read (a bounded scan or a failed read) unless the event carries `takeover: true`; presses
and executor elements stay refused `unsupported` (with `backend` and `reason`); switching backends while running ends the
gestures through the previous one. `control.status`
then also carries `capabilities` and `backendStatus` (counters, the last command, the calibration table), `lastApplied.result`
the command issued, and the ping summary the backend name. `control.bind {display?, executors?, executorPage?}` names what this bridge's events mean (the same spec
`feedback.watch` takes; the loop keeps it observed and the cached generation is what events are checked against) and
returns the current `generation` or why none is claimed, plus the `binding` revision: generations are per spec, so a
replaced spec is a new revision (queued motion dropped, holds rebound) and events must carry `binding` as well as
`generation` (`binding-required` without it, `stale-binding` with an old one, each naming the current revision; releases
need neither). A snapshot built from stale observations is no binding
(`binding-unknown`). Since v0.17.0 (KB-21, control 0.4.0) an executor target is `{executor, element, page?}` and resolves
by (page, executor) against the binding: a page-bound executor needs `page`, a following one must not carry it; a covered
number, a missing page, an empty, reserved or Quickey executor are `target-unavailable` with the reason; the resolved
target (and `lastApplied.target`) names pool and page (`exec<pool>/<page>.<n>.<element>|<assigned>|<function>`); a held
button's or touch's target is **frozen** until its release (the release, a forced end and the unresolved record carry it,
whatever a bank or page change mapped to the control since; `control.status` lists it under `gestureList[].frozen`).
Since v0.18.0 (KB-22, control 0.5.0) the console backend serves executor **keys** as `Press`/`Unpress Page <p>.<e>` (the
configured button function; only the qualified functions Temp, Flash, Toggle, Top, Go+, others `unsupported`) and
executor **faders** as `Fader<Function> Page <p>.<e> At <level>` for the configured fader function (Master and Temp
qualified; Rate, Speed, X, CrossFade, Time `unsupported` until qualified); a fader touch is a hold; a release whose
executor was reassigned or emptied while held is kept as an `assignment-changed` record under `control.status`
`unresolved` (nothing issued on the replacement) until `control.recover` finds the original object back; after the PR #26
review a frozen release is issued only on a current observation of its executor in the same data pool (else kept
`unverified` / `poolChanged`), a refused release is kept too, a hold stays owned until its release applied, a stale
queued down presses nothing, and a held target is `conflict` for every other control; round 2: the verification is a
live read at release time (never the cached binding), a hold whose down never applied is discarded at the session's end
without a release, and an unresolved release reserves its target (`conflict`, `holder: "unresolved"`) until
`control.recover` applies it; round 3: reservations are by the executor's stable address (not its object or function)
and the gesture bound cancels an expired gesture's queued intents. `control.open {leaseMs?, label?}` / `control.renew` /
`control.close` are this connection's session (`conn-<id>`, opened on demand by `control.submit`). `control.submit
{events: [...]}` (at most 32 per request, or `event` for one) admits each event in order and reports every outcome in
place: `{accepted, queued, coalesced?, superseded?, lost, target, generation}` or `{refused: code, message, ...}` with
the module's codes (`bad-event`, `duplicate`, `out-of-order`, `rate`, `binding-unknown`, `stale-generation` with the
current `generation`, `stale-binding` and `binding-required` with the current `binding`, `target-unavailable`, `unsupported`, `mixed-values` and `values-incomplete` (KB-20), `gesture-rebound`, `busy` with the other owner,
`conflict` with the owning session, `capacity`, `queue-full`); a refusal never stops the batch. `control.status {}` is
read-only (sessions with per-device order counters and gestures, counters, the bounded event log, unresolved releases,
`busy`, `yourSession`); `control.recover {}` adopts the releases kept from a previous run and re-attempts every
unresolved one. While a surface gesture is active (a touch or button down, motion within 500 ms, queued intents) the
`[busy]` guard refuses every guarded mutating op (`cmd`, `set`, `setfader`, `lua`, `undo.open`, non-preview `undo.undo`, and the mutating `patch.*`/`bitmap.*`/`dmx.*`/`vars.*`/`tags.protect`/`show.*`/`dialog.press`/`recipe.*`/`osc.*`/`timecode.edit` ops) for every connection with `detail.module = "control"`; motion is
refused `busy` while the hardkeys instance reports another owner. A disconnect, `control=off`, a lease expiry or a
stop ends the connection's gestures through the backend and drops its queued motion. `[control-disabled]` while the
operator has not enabled control; `[no-module]` without the module; `[bad-args]` for malformed arguments.
