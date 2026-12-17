# Editing usability · 2026-12-17

Follow-up to e50120d. Tested on a disposable Orris copy in the running local UI. No changes to module acquisition, adapters, AI requests or execution. Compared with Claude c12c47c. Both branches touch the UI, so preserve the Reach and pad changes when integrating.

![Desktop editor](RENAT-Editor.png)
[Phone layout](RENAT-Editor-phone.png)

* Chromium at 390 × 844, same four nodes. Document height 5210 → 2097 CSS px, inspector top 3543 → 710. These are layout measurements, not human task times. Direct navigation to work, structure, properties and history kept the menu at y=0–1 after fixing the sticky container.
* Single home search result + Enter opened Orris. No empty examples heading. Tool disclosure revealed camera controls without starting capture. Signals disclosure revealed 21 intermediate lanes. Code expands with Space without toggling sound. Active inputs and pending controls have visibility exceptions. Live devices and connected agents were not exercised.
* Escape from search preserved screening. Initially 형상 failed against Shape from a field. Including field_mesh in matching fixed it. Filter to 노드 추가, search 형상, Enter → 5 nodes (c7593ea), Undo → 4 nodes (fb1d640, matching initial content). The request and installation path was not used.
* Desktop 1360 × 870, time entry and source disclosure checked. TypeScript noEmit and 8 tests across palette, i18n, tokens and home passed. Same offline preview limitations as README. No physical phone, assistive technology or independent user study. No claim about subjective appeal or adoption.
