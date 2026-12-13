import BackendStatus from "@/components/BackendStatus";

/** Landing page. Abhi sirf backend connection dikhata hai; sign-in M-02 mein aayega (FR-001). */
export default function HomePage() {
  return (
    <main>
      <h1>EDNOVA</h1>
      <p>AI academic companion for Google Classroom.</p>
      <BackendStatus />
    </main>
  );
}
