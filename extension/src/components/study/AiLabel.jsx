// BR-08: backend ka label na aaye to bhi yahi dikhta hai
export const DEFAULT_AI_LABEL =
  "AI-generated supplementary study aid. Check it against your course materials.";

/** BR-08: AI ke banaye quiz/notes/summary par "supplementary study aid" ka label. */
export default function AiLabel({ text }) {
  return (
    <p className="ai-label" role="note">
      {text || DEFAULT_AI_LABEL}
    </p>
  );
}
