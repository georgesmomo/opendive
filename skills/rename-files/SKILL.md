---
name: Rename files
description: Renames the selected files (or the files of the open folder) in the file manager following a described pattern, after showing the user the before and after list.
triggers:
  - rename these files
  - rename the selected files
  - batch rename
  - renomme ces fichiers
  - renomme les fichiers sélectionnés
  - renommer en lot
  - /rename
params:
  - name: pattern
    description: How the new names should look, in plain words (for example "prefix with the date 2026-12-17", "replace spaces with dashes", "IMG_ -> holiday-, numbered from 1").
    required: true
  - name: scope
    description: Which files to rename.
    required: false
    default: selected
    choices: [selected, folder]
apps: [nautilus, files, dolphin, thunar, nemo, caja, pcmanfm, explorer, finder]
autonomy: confirm-sensitive
---

Rename files through the file manager window. Renaming is reversible only if you keep track of the old names, so you always record them first.

1. Make sure a file manager window is focused (nothing else is allowed during this skill). If none is open, say so and ask the user to open the folder; do not search the disk.
2. Identify the files in scope, following the `scope` parameter:
   - `selected`: only the files currently highlighted. If none is highlighted, ask the user to select them, or whether you should use the whole folder;
   - `folder`: every file visible in the current folder; skip sub-folders unless the user said otherwise.
   Read the names exactly as displayed (use the element list when available; zoom the view or widen the name column if names are cut off). If the list is long (more than 30 files), work in batches of 10 and say so.
3. Compute the new names from `pattern`, in your head, before touching anything:
   - keep each file's extension unless the pattern says to change it;
   - keep names unique: if two files would end up with the same name, or a new name already exists in the folder, stop and ask how to resolve it;
   - avoid characters that are forbidden in file names (`/ \ : * ? " < > |`) and names that start or end with a space.
4. Show the user the complete list "old name -> new name" in one message and wait for a clear yes. This confirmation is required even for a single file. If the user changes something, recompute the list and ask again.
5. Rename one file at a time: click the file, press F2 (or the file manager's Rename command), select the whole name, type the new name, press Enter. After each file verify that the new name is displayed and that the file did not move in the list. If an error dialog appears (name exists, permission denied), stop, report which files were already renamed, and ask what to do.
6. At the end take a last screenshot, compare it with the plan, and report the final list. Mention that the old names were listed in the conversation if the user wants to undo (file managers also usually support Ctrl+Z).

Do not delete, move, copy or open files. Do not rename system or hidden files. Never rename a file whose name you could not read completely.
