// 根据窗口 hash 决定渲染哪个界面：#/quick-add、#/review、#/import、#/practice、#/manage、#/settings 或 #/update
import { ImportPdf } from "./ImportPdf";
import { Manage } from "./Manage";
import { Practice } from "./Practice";
import { QuickAdd } from "./QuickAdd";
import { Review } from "./Review";
import { Settings } from "./Settings";
import { Update } from "./Update";

export default function App() {
  const page = window.location.hash.replace(/^#\/?/, "") || "quick-add";
  if (page === "review") {
    return <Review />;
  }
  if (page === "practice") {
    return <Practice />;
  }
  if (page === "import") {
    return <ImportPdf />;
  }
  if (page === "manage") {
    return <Manage />;
  }
  if (page === "update") {
    return <Update />;
  }
  if (page === "settings") {
    return <Settings />;
  }
  return <QuickAdd />;
}
