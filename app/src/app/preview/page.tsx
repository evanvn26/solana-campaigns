import { redirect } from "next/navigation";

/** The static sample became the interactive demo. */
export default function PreviewPage() {
  redirect("/demo");
}
