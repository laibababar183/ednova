import CourseList from "./CourseList";

/**
 * Signed-in popup ka pehla screen (FR-027): seedha "My Courses". Storyboard (Figure 4.17) ke Meetings aur
 * Notes tiles M-04/M-05 ke saath aayenge; tab tak tiles ki jagah course list hi pehla screen hai.
 */
export default function Home({ onOpenCourse }) {
  return <CourseList onOpenCourse={onOpenCourse} />;
}
