// Material ki qism ka chhota label (Materials tab). TBD-02 ke indexed types.
const MIME_LABELS = {
  "application/pdf": "PDF",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    "Word",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation":
    "PowerPoint",
  "application/vnd.google-apps.document": "Google Doc",
  "application/vnd.google-apps.presentation": "Google Slides",
  "text/plain": "Text",
  "text/markdown": "Text",
};
const SOURCE_LABELS = {
  announcement: "Announcement",
  assignment: "Assignment",
  material: "Material",
};

/** File ho to us ki qism, warna Classroom item ki qism (announcement/assignment/material ka apna text). */
export function materialKind(doc) {
  if (doc.mime_type && MIME_LABELS[doc.mime_type])
    return MIME_LABELS[doc.mime_type];
  if (doc.mime_type) return "File";
  return SOURCE_LABELS[doc.source_type] ?? "Item";
}
