import Link from "next/link";
import { getProfile, listProfiles } from "@/lib/settings";
import { createProfile, deleteProfile, saveProfile, setDefaultProfile } from "@/app/actions";
import { ActionButton } from "@/components/client";
import { ActionForm, SubmitButton, UnsavedHint } from "@/components/feedback";
import { DEFAULT_ANTI_SLOP } from "@/lib/claude/prompts";

const ex = (p?: string) => (p ? `예) ${p}` : undefined);
const INPUT = "input placeholder:italic placeholder:text-zinc-600";

function Field({
  name,
  label,
  value,
  placeholder,
  type = "text",
}: {
  name: string;
  label: string;
  value: string | number | null;
  placeholder?: string;
  type?: string;
}) {
  return (
    <div>
      <label className="label">{label}</label>
      <input name={name} type={type} defaultValue={value ?? ""} placeholder={ex(placeholder)} className={INPUT} />
    </div>
  );
}

function Area({
  name,
  label,
  value,
  placeholder,
  rows = 3,
  hint,
}: {
  name: string;
  label: string;
  value: string;
  placeholder?: string;
  rows?: number;
  hint?: React.ReactNode;
}) {
  return (
    <div className="sm:col-span-2">
      <label className="label">{label}</label>
      <textarea name={name} defaultValue={value} placeholder={ex(placeholder)} rows={rows} className={INPUT} />
      {hint}
    </div>
  );
}

export default async function ProfilePage({ searchParams }: { searchParams: Promise<{ id?: string }> }) {
  const sp = await searchParams;
  const profiles = await listProfiles();
  const p = await getProfile(Number(sp.id) || null);
  const users = profiles.find((x) => x.id === p.id)?._count.contacts ?? 0;
  return (
    <div className="space-y-4">
      <div className="card space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="text-lg font-semibold">My Profiles</h1>
            <p className="text-sm text-zinc-400">
              Each profile is a version of you with its own texting style. Pick which one each contact gets on their page (&quot;Texting as&quot;).
              Contacts without a pick use the default.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <ActionButton action={createProfile.bind(null, p.id)} className="btn btn-primary">
              + Copy “{p.label}” as a new style
            </ActionButton>
            <ActionButton action={createProfile.bind(null, null)}>+ Blank profile</ActionButton>
          </div>
        </div>
        <div role="tablist" aria-label="Profiles" className="flex flex-wrap gap-2">
          {profiles.map((x) => (
            <Link
              key={x.id}
              role="tab"
              aria-selected={x.id === p.id}
              href={`/profile?id=${x.id}`}
              className={`rounded-lg border px-3 py-1.5 text-sm ${
                x.id === p.id ? "border-violet-500 bg-violet-600/20 text-white" : "border-zinc-700 text-zinc-400 hover:text-zinc-100"
              }`}
            >
              {x.label}
              {x.isDefault && <span className="ml-1 text-[10px] uppercase text-emerald-300">default</span>}
              <span className="ml-1 text-xs text-zinc-500">· {x.isDefault ? "everyone else" : `${x._count.contacts} contact${x._count.contacts === 1 ? "" : "s"}`}</span>
            </Link>
          ))}
        </div>
      </div>

    <ActionForm key={p.id} action={saveProfile.bind(null, p.id)} success={`“${p.label}” saved. New replies for its contacts use it.`} className="space-y-6" warnUnsaved>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold">Editing: {p.label}</h2>
          <p className="text-sm text-zinc-400">
            {p.isDefault
              ? `Default profile: used for every contact that hasn't been given another one${users ? ` (plus ${users} picked explicitly)` : ""}.`
              : users
                ? `Used for ${users} contact${users === 1 ? "" : "s"}.`
                : "Not used by any contact yet. Open a contact and choose this under “Texting as”."}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <UnsavedHint />
          <SubmitButton>Save</SubmitButton>
        </div>
      </div>

      <section className="card grid gap-3 sm:grid-cols-2">
        <h2 className="font-semibold sm:col-span-2">This profile</h2>
        <Field name="label" label="Profile name (only you see this)" value={p.label} placeholder="Main / 차분한 버전 / 장난꾸러기" />
        <div className="flex items-end">
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" name="mirrorPastMessages" defaultChecked={p.mirrorPastMessages} className="mt-1" />
            <span>
              Also copy how I&apos;ve actually texted each contact
              <span className="block text-xs text-zinc-500">
                On: your real past messages shape the voice too (best for your natural style). Off: this profile&apos;s style wins, even if you used to text them differently (best for a new style).
              </span>
            </span>
          </label>
        </div>
      </section>

      <section className="card grid gap-3 sm:grid-cols-2">
        <h2 className="font-semibold sm:col-span-2">Identity & stats</h2>
        <Field name="name" label="Name" value={p.name} placeholder="김민준" />
        <Field name="nickname" label="Nickname" value={p.nickname} placeholder="민준 / MJ" />
        <Field name="age" label="Age" value={p.age} type="number" />
        <Field name="heightCm" label="Height (cm)" value={p.heightCm} type="number" />
        <Field name="mbti" label="MBTI" value={p.mbti} placeholder="ENFP" />
        <Field name="languages" label="Languages" value={p.languages} />
        <Field name="city" label="City" value={p.city} />
        <Field name="neighborhood" label="Neighborhood (for date spots / travel)" value={p.neighborhood} placeholder="마포구 연남동" />
        <div className="sm:col-span-2">
          <Field name="job" label="Job / Major" value={p.job} placeholder="백엔드 개발자 / 컴공 4학년" />
        </div>
      </section>

      <section className="card grid gap-3 sm:grid-cols-2">
        <h2 className="font-semibold sm:col-span-2">Personality & lifestyle</h2>
        <Area name="hobbies" label="Hobbies" value={p.hobbies} placeholder="클라이밍, 필름카메라, 롤…" />
        <Area name="favoriteFoods" label="Favorite foods" value={p.favoriteFoods} rows={2} />
        <Area name="favoriteCafes" label="Favorite cafes / spots" value={p.favoriteCafes} rows={2} />
        <Area name="favoriteGames" label="Favorite games" value={p.favoriteGames} rows={2} />
        <Area name="weeklySchedule" label="Weekly schedule / busy hours" value={p.weeklySchedule} placeholder="평일 10-19 근무, 화/목 저녁 운동, 주말 대체로 여유" />
        <Area name="datingGoals" label="Dating goals" value={p.datingGoals} />
        <Area name="strengths" label="Strengths" value={p.strengths} rows={2} />
        <Area name="blindSpots" label="Personal blind spots to guard against" value={p.blindSpots} placeholder="답장 너무 빨리 함, 질문만 계속함, 장문 보냄…" rows={2} />
      </section>

      <section className="card grid gap-3 sm:grid-cols-2">
        <h2 className="font-semibold sm:col-span-2">My natural voice</h2>
        <Area
          name="voiceSamples"
          label="15–30 real messages you've written (one per line, Korean / English as you actually type)"
          value={p.voiceSamples}
          rows={12}
          hint={
            p.voiceSamples.trim() ? (
              <p className="mt-1 text-xs text-emerald-400">
                ✓ {p.voiceSamples.split("\n").filter((l) => l.trim()).length} messages saved
              </p>
            ) : (
              <p className="mt-1 text-xs text-amber-300">
                ⚠ Nothing saved here yet. The grey text is only an example: type or paste your own messages, then press Save.
              </p>
            )
          }
          placeholder={"ㅋㅋㅋㅋ아 그거 진짜 웃기다\n오늘 뭐함\n헐 대박\n나 지금 퇴근~\n그럼 담주에 가보자 ㅋㅋ"}
        />
        <Field name="laughStyle" label="Laugh style" value={p.laughStyle} placeholder="ㅋㅋ (ㅎㅎ 거의 안 씀)" />
        <Field name="tildeUsage" label="~ usage" value={p.tildeUsage} placeholder="가끔, 말끝에만" />
        <Field name="emojiUsage" label="Emoji usage" value={p.emojiUsage} placeholder="거의 안 씀 / 😂만 씀" />
        <Field name="typicalBubbleLength" label="Typical bubble length" value={p.typicalBubbleLength} />
        <Area
          name="antiSlopRules"
          label="Your extra anti-AI-slop rules (on top of the built-in ones)"
          value={p.antiSlopRules}
          placeholder={"예) '혹시' 남발 금지, 물음표 두 개 금지, 영어 섞지 말 것"}
        />
        <Area name="extraNotes" label="Anything else Claude should know about you" value={p.extraNotes} rows={2} />
        <details className="text-xs text-zinc-500 sm:col-span-2">
          <summary className="cursor-pointer">Built-in anti-slop rules (always on)</summary>
          <pre className="mt-2 whitespace-pre-wrap font-sans">{DEFAULT_ANTI_SLOP}</pre>
        </details>
      </section>

      <div className="flex items-center gap-3">
        <SubmitButton>Save profile</SubmitButton>
        <UnsavedHint />
      </div>
    </ActionForm>

      <div className="card flex flex-wrap items-center gap-2 text-sm">
        {p.isDefault ? (
          <span className="text-zinc-500">This is the default profile. To delete it, make another profile the default first.</span>
        ) : (
          <>
            <ActionButton action={setDefaultProfile.bind(null, p.id)} success={`“${p.label}” is now the default`}>
              Make default
            </ActionButton>
            <ActionButton
              action={deleteProfile.bind(null, p.id)}
              className="btn btn-danger"
              confirm={`Delete the “${p.label}” profile?${users ? ` Its ${users} contact(s) go back to the default profile.` : ""}`}
            >
              Delete profile
            </ActionButton>
          </>
        )}
      </div>
    </div>
  );
}
