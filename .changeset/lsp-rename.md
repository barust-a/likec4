---
'@likec4/language-server': patch
---

Fix renaming symbols in the editor: tags keep their `#`, references to `instanceOf` without a name and to imported elements follow the new name of the element, `this` and `it` stay as they are, and keywords such as `model` can no longer be renamed
