import { copyFile, mkdir, rm } from "node:fs/promises";

const files = ["index.html", "styles.css", "app.js", "granola.js", "suggestions.js", "workflow.js", "workspace.js", "guide.html", "guide.css", "guide.js", "app-icon.svg"];

await rm("dist", { force: true, recursive: true });
await mkdir("dist", { recursive: true });

await Promise.all(files.map((file) => copyFile(file, `dist/${file}`)));
