"use client";
import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import { LogoTile } from "@/app/components/logo-tile";
import { usePageAnswer } from "@/app/components/page-answer";
import { redrawn } from "@/app/components/redrawn-picture";
import { ActionOutcome, Button, ChoiceGroup, ConfirmDialog, Field } from "@/app/components/ui";
import { pictureSize, pictureTypeOf } from "@/lib/pictures/picture";
import { ICONS } from "@/lib/pwa/icon-sizes";
import { logoBox } from "@/lib/pwa/logo-box";
import { CHOOSE_A_PICTURE, LOGO_MAX_BYTES, LOGO_SIDE, NOT_A_PICTURE, PICTURE_TOO_BIG, isLogoBehind, logoHref, type ClubLogo, type LogoBehind } from "@/lib/settings/club-logo-rules";
import { removeLogoAction, saveLogoBehindAction } from "../actions";

type Done = { ok: true; message: string } | { ok: false; errors: string[] };
/** A picture chosen and made smaller, not saved yet. */
type Picked = { body: Blob; src: string; width: number; height: number };
const failed = { ok: false as const, errors: [ACTION_FAILED] };

/** The picture as it would be sent, or why it can't be: told by its bytes, drawn again smaller, its see-through parts kept. */
async function pick(file: File): Promise<Picked | string> {
  const type = pictureTypeOf(new Uint8Array(await file.slice(0, 16).arrayBuffer()));
  const body = type && (await redrawn(file, LOGO_SIDE, type));
  const size = body && pictureSize(type, new Uint8Array(await body.arrayBuffer()));
  if (!body || !size) return NOT_A_PICTURE;
  if (body.size > LOGO_MAX_BYTES) return PICTURE_TOO_BIG;
  return { body, src: URL.createObjectURL(body), ...size };
}

/**
 * The club's logo, on Change club settings (issue 195): the picture, what goes behind it, and how both look at the top
 * of a page and as the app icon before anything is saved. A new picture goes up by itself (POST
 * /staff/settings/club/logo); changing only what is behind the saved one sends no picture. The server checks it again.
 */
export function LogoForm({ name, shortName, logo }: { name: string; shortName: string; logo: ClubLogo | null }) {
  const router = useRouter();
  const sayOnPage = usePageAnswer();
  const [picked, setPicked] = useState<Picked | null>(null);
  const [behind, setBehind] = useState<LogoBehind>(logo?.behind ?? "white");
  const [outcome, setOutcome] = useState<Done | null>(null);
  const [pending, startSaving] = useTransition();
  const input = useRef<HTMLInputElement>(null), answer = useRef<HTMLDivElement>(null);
  const latest = useRef(0);
  useEffect(() => () => { if (picked) URL.revokeObjectURL(picked.src); }, [picked]);

  const say = (d: Done) => { setOutcome(d); requestAnimationFrame(() => answer.current?.focus()); };
  const forget = () => { latest.current++; setPicked(null); if (input.current) input.current.value = ""; };

  async function choose(file: File | undefined) {
    const turn = ++latest.current;
    setOutcome(null);
    const p = file ? await pick(file) : null;
    if (turn !== latest.current) { if (p && typeof p !== "string") URL.revokeObjectURL(p.src); return; } // another was chosen meanwhile
    if (typeof p === "string") { forget(); say({ ok: false, errors: [p] }); } else setPicked(p);
  }

  function save() {
    if (pending) return;
    if (!picked && !logo) { say({ ok: false, errors: [CHOOSE_A_PICTURE] }); return; }
    startSaving(async () => {
      const r: Done = picked ? await send(picked.body, behind) : await safely(() => saveLogoBehindAction(behind), failed);
      say(r);
      if (r.ok) { forget(); router.refresh(); }
    });
  }

  async function remove(): Promise<Done> {
    const r = await safely(() => removeLogoAction(), failed);
    if (r.ok) { forget(); setOutcome(null); sayOnPage?.(r); router.refresh(); }
    return r;
  }

  const shown = picked ? { version: "", width: picked.width, height: picked.height, behind } : logo && { ...logo, behind };
  const src = picked?.src ?? (logo ? logoHref(logo) : undefined);
  const box = shown && logoBox(shown, ICONS["icon-512.png"]);
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); save(); }}>
      <Field id="club-logo" label="Club logo" hint="A PNG or JPEG. A square one fills the app icon best.">
        {(aria) => <input ref={input} type="file" accept="image/png,image/jpeg" className="file-input" {...aria} onChange={(e) => { void choose(e.currentTarget.files?.[0]); }} />}
      </Field>
      <ChoiceGroup name="behind" legend="Behind the logo" options={[{ value: "white", label: "White" }, { value: "color", label: "The club's color" }]}
        value={behind} onChange={(v) => { if (isLogoBehind(v)) setBehind(v); }} />
      {shown && box && (
        <div>
          <div className="logo-preview" aria-hidden="true">
            <div className="club-preview"><LogoTile shortName={shortName} logo={shown} src={src} /><span className="club">{name}</span></div>
            <span className="app-icon-preview" data-behind={behind}>
              {/* eslint-disable-next-line @next/next/no-img-element -- the same small picture as the tile's */}
              <img src={src} alt="" style={{ width: `${box.width * 100}%`, height: `${box.height * 100}%` }} />
            </span>
          </div>
          <p className="hint">At the top of every page, and as the app icon.</p>
        </div>
      )}
      {outcome && <ActionOutcome state={outcome} ref={answer} />}
      <div className="row-actions">
        <Button type="submit" busy={pending}>{pending ? "Saving…" : "Save the logo"}</Button>
        {logo && <ConfirmDialog label="Remove the logo" consequence="Every page and the app icon go back to your short name." cancelLabel="Keep it" busyLabel="Removing…" answerHere={false} act={remove} />}
      </div>
    </form>
  );
}

/** Sends the picture's bytes alone, with what goes behind it in the address. */
async function send(body: Blob, behind: LogoBehind): Promise<Done> {
  try {
    const res = await fetch(`/staff/settings/club/logo?behind=${behind}`, { method: "POST", body, headers: { "content-type": "application/octet-stream" } });
    return (await res.json()) as Done;
  } catch {
    return failed;
  }
}
