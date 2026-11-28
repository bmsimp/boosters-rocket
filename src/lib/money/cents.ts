// Moved to the core (src/lib/cents.ts): a money figure is drawn one way, with accounting or without (stage 5's slice P5;
// docs/superpowers/specs/2026-11-28-accounting-plugin-design.md, section 4). This path stays for the files that still
// import it until slice P7 moves them.
export * from "@/lib/cents";
