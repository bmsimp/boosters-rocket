import type { MyClubFile } from "@/lib/files/club-parent";
import { groupsWords } from "@/lib/groups/words";
import { fileSizeWords, FILE_WORDS, isPicture } from "@/lib/files/types";
import { LinkButton, List, ListRow, LocalTime, SectionLabel } from "@/app/components/ui";

/** "Added Dec 2" or "Updated Dec 20": when the copy families have now went up. */
const When = ({ file }: { file: MyClubFile }) => <>{file.updated ? "Updated" : "Added"} <span className="file-when"><LocalTime iso={file.at.toISOString()} dateOnly /></span></>;

/** "For Drumline": a file's groups this family's own students are in; nothing for a file for everyone. */
const forWords = (f: MyClubFile) => (f.forGroups.length ? [`For ${groupsWords(f.forGroups.map((name) => ({ name, active: true })))}`] : []);

/** The club's files in the order staff chose: each its name, who it is for when that is groups, its kind and size, when it went up, and its button. */
export function ClubFileList({ files }: { files: MyClubFile[] }) {
  return (
    <List label="Club files">
      {files.map((f) => (
        <ListRow key={f.id} title={f.name} meta={[...forWords(f), FILE_WORDS[f.type], fileSizeWords(f.size), <When key="at" file={f} />]}
          action={<LinkButton plain size="sm" variant="tonal" href={`/files/${f.id}`}>{isPicture(f.type) ? "Open" : "Download"}<span className="visually-hidden"> {f.name}</span></LinkButton>} />
      ))}
    </List>
  );
}

/** Home's Club files, the last of its lists: the file added or updated last, and the way to them all. */
export function HomeClubFiles({ newest }: { newest: MyClubFile }) {
  return (
    <section className="home-files" aria-labelledby="files-h">
      <SectionLabel id="files-h">Club files</SectionLabel>
      <List>
        <ListRow title={newest.name} meta={["Newest", <When key="at" file={newest} />]}
          action={<LinkButton size="sm" variant="tonal" href="/files">See club files</LinkButton>} />
      </List>
    </section>
  );
}
