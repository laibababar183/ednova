---
name: srs
description: Look up exact EDNOVA spec text (FR-xxx, BR-xx, NFR-xx, UC-xx, API-xx, SEC-xx, CON-xx, modules M-0x, algorithms, data design, REST API) from EDNOVA_SRS_SDS.pdf. Use before implementing, changing, or testing any EDNOVA feature, or when the user asks what the spec says.
---

# EDNOVA spec lookup

The spec is `EDNOVA_SRS_SDS.pdf` at the repo root. Diagrams are images; only the text is searchable.

## Steps
1. Extract the text once per session into your scratchpad directory (not the repo):
   `pdftotext -layout EDNOVA_SRS_SDS.pdf "<scratchpad>/ednova.txt"`
   If the file already exists in the scratchpad from earlier this session, reuse it. The output is not UTF-8: it has a legacy encoding, so read it with Read/Grep and don't edit it.
2. Grep for the ID or topic named in `$ARGUMENTS` (e.g. `FR-011`, `BR-05`, `API-06`, `Algorithm 2`, `4.4 Data Design`). Then read about 40 lines around each hit.
   Tables were extracted in columns, so their cells can be interleaved. When a row looks scrambled, check the ID in the other place it appears:
   - Section 3.1 is the catalogue; Section 3.2 has the detailed spec of each FR.
   - Section 3.4 lists the BRs.
   - Section 5.3 has the REST API.
3. Where to find things:
   - Section 1.3: modules
   - Section 2.3: tech stack
   - Section 2.4: constraints and assumptions
   - Section 3.5: NFRs
   - Section 3.6: interfaces
   - Section 4.2: architecture
   - Section 4.4: data entities
   - Section 4.6: security
   - Section 4.7: risks and sprints
   - Section 5.1: algorithms
   - Section 5.3: REST API
   - Chapter 6: test cases (UT-xx)
   - Appendix D: TBD list
4. Check the diagrams too. They are images, and text extraction misses them, so open the ones for the module you are working on. Figures:
   - 4.1: architecture
   - 4.2–4.4: sequence diagrams; 4.4 is GCR sync (UC-08)
   - 4.5–4.6: activity/state; 4.6 is the knowledge-base sync state diagram
   - 4.7: ER diagram
   - 4.8: DFD
   - 4.9: class diagram
   - 4.10: deployment
   - 4.11–4.17: storyboards
   - Section 5.4 screenshots are dummy mockups; ignore them.

   How to view a figure:
   - Grep `ednova.txt` for `Figure 4.x:` to find its caption. The image is often on the page just before the caption.
   - The backend venv's pypdf needs Pillow, so don't install into the project venv. Use a scratch venv: `python -m venv "<scratchpad>/pdfvenv" && "<scratchpad>/pdfvenv/Scripts/python.exe" -m pip install -q pypdf pillow`.
   - Save the page images with `PdfReader(pdf).pages[N-1].images` → `img.image.save("<scratchpad>/figs/pageN_j.png")`, then open the PNG with Read.
   - The page index N is the PDF page number, which can be one page off from the printed number.
   - Compare the plan against the diagram as well as the text, and say where they differ.
5. Report the requirement statement, its acceptance criteria, its dependencies and any related BR, quoted from the spec. If the spec marks something as TBD, say so; don't invent a value.
