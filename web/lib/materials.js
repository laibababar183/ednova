// Materials tab (user-approved addition, extension ke Materials tab ke barabar): material ki qism ka label
// aur link ki safety. Labels extension ke `src/materials.js` jaise hain (TBD-02 ke indexed types).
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

// Sirf yehi Google hosts, jo sync se aane wale links mein hote hain (Classroom item, Drive file, Docs/Slides)
export const ALLOWED_LINK_HOSTS = [
  "classroom.google.com",
  "drive.google.com",
  "docs.google.com",
];

/** File ho to us ki qism (PDF, Word...), warna Classroom item ki qism (Announcement, Assignment, Material). */
export function materialKind(doc) {
  if (doc.mime_type && MIME_LABELS[doc.mime_type])
    return MIME_LABELS[doc.mime_type];
  if (doc.mime_type) return "File";
  return SOURCE_LABELS[doc.source_type] ?? "Item";
}

/**
 * Link tabhi lautata hai jab wo https ho aur host upar ki list mein ho; warna null (link nahi dikhta).
 * Is se javascript:, data:, http: ya kisi aur site ka link kabhi nahi khulta.
 */
export function safeMaterialLink(link) {
  if (typeof link !== "string" || !link) return null;
  let url;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  if (!ALLOWED_LINK_HOSTS.includes(url.hostname)) return null;
  return url.href;
}
