import { useState } from "react";
import { IconClose } from "@douyinfe/semi-icons";
import { Button, Input, Select, Tag } from "@douyinfe/semi-ui";
import type { SkillLevel } from "@yfp/contracts";
import "./people-editors.css";

export type SkillsValue = { skills: string[]; levels: Record<string, SkillLevel> };

const levelOptions = [
  { label: "了解", value: 1 },
  { label: "熟练", value: 2 },
  { label: "精通", value: 3 },
];

/** Skills a person lists only become levelled when chosen; unlisted levels count as 熟练. */
export const DEFAULT_SKILL_LEVEL: SkillLevel = 2;

export function skillsValue(person: { skills: string[]; skillLevels: Record<string, SkillLevel> }): SkillsValue {
  return { skills: person.skills, levels: person.skillLevels };
}

/** Skill chips with a level each; typing a name and pressing Enter (or a comma) adds it. */
export function SkillsEditor({ value, onChange, disabled }: { value: SkillsValue; onChange: (next: SkillsValue) => void; disabled?: boolean }) {
  const [draft, setDraft] = useState("");

  function add(raw: string) {
    const names = raw.split(/[，,\n]/).map((name) => name.trim()).filter((name) => name && name.length <= 80);
    const skills = [...value.skills];
    for (const name of names) if (!skills.includes(name) && skills.length < 30) skills.push(name);
    onChange({ ...value, skills });
    setDraft("");
  }

  function remove(skill: string) {
    const levels = { ...value.levels };
    delete levels[skill];
    onChange({ skills: value.skills.filter((name) => name !== skill), levels });
  }

  return <div className="people-skills">
    {value.skills.length > 0 ? <ul className="people-skills__list">
      {value.skills.map((skill) => <li className="people-skills__item" key={skill}>
        <span className="people-skills__name" title={skill}>{skill}</span>
        <Select
          aria-label={`${skill} 熟练度`}
          className="people-skills__level"
          disabled={disabled}
          onChange={(level) => onChange({ ...value, levels: { ...value.levels, [skill]: level as SkillLevel } })}
          optionList={levelOptions}
          size="small"
          value={value.levels[skill] ?? DEFAULT_SKILL_LEVEL}
        />
        <Button aria-label={`移除 ${skill}`} disabled={disabled} icon={<IconClose />} onClick={() => remove(skill)} size="small" theme="borderless" type="tertiary" />
      </li>)}
    </ul> : null}
    <div className="people-skills__add">
      <Input
        disabled={disabled || value.skills.length >= 30}
        maxLength={400}
        onChange={setDraft}
        onEnterPress={(event) => { event.preventDefault(); add(draft); }}
        placeholder={value.skills.length >= 30 ? "最多 30 项技能" : "输入技能后回车，可用逗号一次添加多个"}
        value={draft}
      />
      <Button disabled={disabled || !draft.trim()} onClick={() => add(draft)} theme="outline">添加</Button>
    </div>
  </div>;
}

const levelNames: Record<SkillLevel, string> = { 1: "了解", 2: "熟练", 3: "精通" };

/** Read-only skills; levels other than the default are spelled out. */
export function SkillTags({ skills, levels, empty = "未填写技能" }: { skills: string[]; levels: Record<string, SkillLevel>; empty?: string }) {
  if (skills.length === 0) return <>{empty}</>;
  return <span className="people-skills__tags">
    {skills.map((skill) => {
      const level = levels[skill] ?? DEFAULT_SKILL_LEVEL;
      return <Tag color={level === 3 ? "blue" : "grey"} key={skill} size="small" type="ghost">{skill}{level === DEFAULT_SKILL_LEVEL ? "" : ` · ${levelNames[level]}`}</Tag>;
    })}
  </span>;
}
