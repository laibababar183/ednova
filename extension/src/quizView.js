// Quiz ki answer key extension tak na pahunche: backend ke QuizOut mein pehle hi nahi hoti, phir bhi popup sirf
// in allowlist fields ko state/screen tak aane deta hai (answer_index, model_answer, explanation kabhi nahi).
// Submit ke baad ka nateeja (UC-06 step 5) alag hai aur kabhi chrome.storage mein save nahi hota.

/** Sawal ke sirf dikhane wale fields. */
export function toQuestionView(question) {
  return {
    index: question.index,
    type: question.type,
    question: question.question,
    options: Array.isArray(question.options)
      ? question.options.map(String)
      : [],
  };
}

/** Quiz ke sirf dikhane wale fields (FR-008, UC-06 step 1). */
export function toQuizView(quiz) {
  return {
    id: quiz.id,
    title: quiz.title,
    question_type: quiz.question_type,
    questions: (quiz.questions ?? []).map(toQuestionView),
    sources: quiz.sources ?? [],
    label: quiz.label,
  };
}
