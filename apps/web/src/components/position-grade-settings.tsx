import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IconEditStroked, IconPlus } from "@douyinfe/semi-icons";
import { Banner, Button, Checkbox, Form, Modal, Table, Tag, Toast } from "@douyinfe/semi-ui";
import type { ColumnProps } from "@douyinfe/semi-ui/lib/es/table/interface";
import { dutyLabels, softwarePositionPresets, type Duty } from "@yfp/contracts";
import type { GradeView, PositionView } from "@yfp/contracts";

import { api } from "@/lib/api";
import { focusFirstInvalidField, modalBodyStyle } from "@/lib/form";
import { useWorkspace } from "@/components/workspace";
import { ErrorPanel, LoadingPanel } from "@/components/states";

const dialogWidth = "min(560px, calc(100vw - 32px))";
const dutyOptions = (Object.keys(dutyLabels) as Duty[]).map((value) => ({ label: dutyLabels[value], value }));

type PositionValues = { name?: string; description?: string; defaultDuties?: Duty[]; skills?: string; sortOrder?: number; archived?: boolean };
type GradeValues = { name?: string; rank?: number; description?: string; archived?: boolean };

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

function splitSkills(value: string | undefined) {
  return String(value ?? "").split(/[，,\n]/).map((skill) => skill.trim()).filter(Boolean);
}

function useCatalogKeys() {
  const { session } = useWorkspace();
  return {
    positions: ["positions", session.tenant.id] as const,
    grades: ["grades", session.tenant.id] as const,
    people: ["adminPeople", session.tenant.id, session.person.id] as const,
  };
}

function PositionDialog({ position }: { position?: PositionView }) {
  const { session } = useWorkspace();
  const keys = useCatalogKeys();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (values: PositionValues) => {
      const input = {
        name: String(values.name ?? "").trim(),
        description: String(values.description ?? "").trim(),
        defaultDuties: values.defaultDuties ?? [],
        skills: splitSkills(values.skills),
        sortOrder: Number(values.sortOrder ?? 0),
      };
      return position
        ? api.updatePosition(position.id, session.csrfToken, { ...input, archived: Boolean(values.archived), version: position.rowVersion })
        : api.createPosition(session.csrfToken, input);
    },
    onSuccess: (saved) => {
      queryClient.invalidateQueries({ queryKey: keys.positions });
      queryClient.invalidateQueries({ queryKey: keys.people });
      setOpen(false);
      Toast.success(position ? `已更新岗位“${saved.name}”` : `已添加岗位“${saved.name}”`);
    },
    onError: (error) => setFormError(errorMessage(error, "保存岗位失败")),
  });

  return <>
    {position
      ? <Button icon={<IconEditStroked />} onClick={() => { setFormError(null); setOpen(true); }} size="small" theme="outline">编辑</Button>
      : <Button icon={<IconPlus />} onClick={() => { setFormError(null); setOpen(true); }} theme="solid">添加岗位</Button>}
    <Modal bodyStyle={modalBodyStyle} centered closable={!save.isPending} footer={null} maskClosable={!save.isPending} onCancel={() => { if (!save.isPending) setOpen(false); }} title={position ? `编辑岗位 ${position.name}` : "添加岗位"} visible={open} width={dialogWidth}>
      <div className="administration-dialog">
        <p className="administration-dialog__intro">岗位用于派单匹配：加入项目时按默认可担任的角色预填，Agent 推荐执行人时参考岗位与技能。</p>
        <Form<PositionValues>
          autoScrollToError
          className="administration-dialog__form"
          initValues={{
            name: position?.name ?? "",
            description: position?.description ?? "",
            defaultDuties: position?.defaultDuties ?? ["executor"],
            skills: position?.skills.join("，") ?? "",
            sortOrder: position?.sortOrder ?? 0,
            archived: position?.archived ?? false,
          }}
          key={`${position?.rowVersion ?? "new"}:${open ? "open" : "closed"}`}
          onSubmit={(values) => { setFormError(null); save.mutate(values); }}
          onSubmitFail={focusFirstInvalidField}
        >
          <div className="grid gap-4 sm:grid-cols-[1fr_120px]">
            <Form.Input field="name" label="岗位名称" maxLength={60} placeholder="如：前端工程师" rules={[{ message: "请输入岗位名称。", required: true }]} />
            <Form.InputNumber field="sortOrder" label="排序" max={10000} min={0} />
          </div>
          <Form.CheckboxGroup direction="horizontal" field="defaultDuties" label="默认可担任" options={dutyOptions} />
          <Form.Input extraText="用逗号分隔，如：React，TypeScript。" field="skills" label="典型技能" maxLength={2400} />
          <Form.TextArea field="description" label="说明" maxLength={500} rows={3} />
          {position ? <Form.Switch extraText="停用后不能再选给新的人员，已设置的人员保留。" field="archived" label="停用" /> : null}
          {formError ? <Banner bordered description={formError} fullMode={false} title="无法保存岗位" type="danger" /> : null}
          <div className="administration-dialog__actions">
            <Button disabled={save.isPending} onClick={() => setOpen(false)} theme="borderless">取消</Button>
            <Button disabled={save.isPending} htmlType="submit" loading={save.isPending} theme="solid">保存</Button>
          </div>
        </Form>
      </div>
    </Modal>
  </>;
}

function PositionPresetDialog({ existing }: { existing: PositionView[] }) {
  const { session } = useWorkspace();
  const keys = useCatalogKeys();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const taken = useMemo(() => new Set(existing.map((position) => position.name)), [existing]);
  const available = softwarePositionPresets.filter((preset) => !taken.has(preset.name));
  const [selected, setSelected] = useState<string[]>([]);
  const save = useMutation({
    mutationFn: async (names: string[]) => {
      let created = 0;
      for (const preset of softwarePositionPresets) {
        if (!names.includes(preset.name)) continue;
        await api.createPosition(session.csrfToken, preset);
        created += 1;
      }
      return created;
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: keys.positions });
    },
    onSuccess: (created) => {
      setOpen(false);
      Toast.success(`已添加 ${created} 个岗位`);
    },
    onError: (error) => setFormError(errorMessage(error, "添加预设岗位失败")),
  });
  const openDialog = () => { setFormError(null); setSelected(available.map((preset) => preset.name)); setOpen(true); };

  return <>
    <Button onClick={openDialog} theme="outline">从预设添加</Button>
    <Modal bodyStyle={modalBodyStyle} centered closable={!save.isPending} footer={null} maskClosable={!save.isPending} onCancel={() => { if (!save.isPending) setOpen(false); }} title="从预设添加岗位" visible={open} width={dialogWidth}>
      <div className="administration-dialog">
        <p className="administration-dialog__intro">常见的软件研发岗位，已带默认可担任的角色与典型技能，添加后仍可逐个编辑或停用。已存在的同名岗位不会重复添加。</p>
        {available.length === 0 ? <div className="administration-surface__empty"><strong>预设岗位都已添加</strong></div> : <>
          <div className="flex items-center justify-between text-sm">
            <span className="text-muted-foreground">已选 {selected.length} / {available.length}</span>
            <Button onClick={() => setSelected(selected.length === available.length ? [] : available.map((preset) => preset.name))} size="small" theme="borderless">{selected.length === available.length ? "全不选" : "全选"}</Button>
          </div>
          <Checkbox.Group className="grid gap-2" onChange={(values) => setSelected(values as string[])} value={selected}>
            {available.map((preset) => <Checkbox key={preset.name} value={preset.name}>
              <span className="flex flex-col">
                <span className="font-medium">{preset.name} <span className="text-xs font-normal text-muted-foreground">{preset.defaultDuties.map((duty) => dutyLabels[duty]).join("、")}</span></span>
                <span className="text-xs text-muted-foreground">{preset.skills.join("、")}</span>
              </span>
            </Checkbox>)}
          </Checkbox.Group>
        </>}
        {formError ? <Banner bordered description={formError} fullMode={false} title="未能全部添加" type="danger" /> : null}
        <div className="administration-dialog__actions">
          <Button disabled={save.isPending} onClick={() => setOpen(false)} theme="borderless">取消</Button>
          <Button disabled={save.isPending || selected.length === 0} loading={save.isPending} onClick={() => { setFormError(null); save.mutate(selected); }} theme="solid">添加 {selected.length} 个岗位</Button>
        </div>
      </div>
    </Modal>
  </>;
}

function GradeDialog({ grade, nextRank }: { grade?: GradeView; nextRank: number }) {
  const { session } = useWorkspace();
  const keys = useCatalogKeys();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (values: GradeValues) => {
      const input = { name: String(values.name ?? "").trim(), rank: Number(values.rank ?? 0), description: String(values.description ?? "").trim() };
      return grade
        ? api.updateGrade(grade.id, session.csrfToken, { ...input, archived: Boolean(values.archived), version: grade.rowVersion })
        : api.createGrade(session.csrfToken, input);
    },
    onSuccess: (saved) => {
      queryClient.invalidateQueries({ queryKey: keys.grades });
      queryClient.invalidateQueries({ queryKey: keys.people });
      setOpen(false);
      Toast.success(grade ? `已更新职级“${saved.name}”` : `已添加职级“${saved.name}”`);
    },
    onError: (error) => setFormError(errorMessage(error, "保存职级失败")),
  });

  return <>
    {grade
      ? <Button icon={<IconEditStroked />} onClick={() => { setFormError(null); setOpen(true); }} size="small" theme="outline">编辑</Button>
      : <Button icon={<IconPlus />} onClick={() => { setFormError(null); setOpen(true); }} theme="solid">添加职级</Button>}
    <Modal bodyStyle={modalBodyStyle} centered closable={!save.isPending} footer={null} maskClosable={!save.isPending} onCancel={() => { if (!save.isPending) setOpen(false); }} title={grade ? `编辑职级 ${grade.name}` : "添加职级"} visible={open} width={dialogWidth}>
      <div className="administration-dialog">
        <p className="administration-dialog__intro">序位越大越资深。Agent 按序位匹配工作难度与评审人。</p>
        <Form<GradeValues>
          autoScrollToError
          className="administration-dialog__form"
          initValues={{ name: grade?.name ?? "", rank: grade?.rank ?? nextRank, description: grade?.description ?? "", archived: grade?.archived ?? false }}
          key={`${grade?.rowVersion ?? "new"}:${open ? "open" : "closed"}`}
          onSubmit={(values) => { setFormError(null); save.mutate(values); }}
          onSubmitFail={focusFirstInvalidField}
        >
          <div className="grid gap-4 sm:grid-cols-[1fr_120px]">
            <Form.Input field="name" label="职级名称" maxLength={40} placeholder="如：P6、高级" rules={[{ message: "请输入职级名称。", required: true }]} />
            <Form.InputNumber field="rank" label="序位" max={1000} min={0} rules={[{ message: "请输入序位。", required: true }]} />
          </div>
          <Form.TextArea field="description" label="说明" maxLength={500} rows={3} />
          {grade ? <Form.Switch extraText="停用后不能再选给新的人员，已设置的人员保留。" field="archived" label="停用" /> : null}
          {formError ? <Banner bordered description={formError} fullMode={false} title="无法保存职级" type="danger" /> : null}
          <div className="administration-dialog__actions">
            <Button disabled={save.isPending} onClick={() => setOpen(false)} theme="borderless">取消</Button>
            <Button disabled={save.isPending} htmlType="submit" loading={save.isPending} theme="solid">保存</Button>
          </div>
        </Form>
      </div>
    </Modal>
  </>;
}

function ArchivedTag({ archived }: { archived: boolean }) {
  return archived ? <Tag color="grey" size="small" type="ghost">已停用</Tag> : null;
}

function PositionsSection() {
  const keys = useCatalogKeys();
  const query = useQuery({ queryKey: keys.positions, queryFn: api.positions });
  const columns = useMemo<ColumnProps<PositionView>[]>(() => [
    {
      dataIndex: "name",
      render: (_value: unknown, position: PositionView) => <div className="flex flex-col">
        <span className="flex items-center gap-2 font-medium">{position.name}<ArchivedTag archived={position.archived} /></span>
        {position.description ? <span className="text-xs text-muted-foreground">{position.description}</span> : null}
      </div>,
      title: "岗位",
      width: 220,
    },
    {
      dataIndex: "defaultDuties",
      render: (duties: Duty[]) => duties.length > 0 ? <div className="flex flex-wrap gap-1">{duties.map((duty) => <Tag key={duty} size="small">{dutyLabels[duty]}</Tag>)}</div> : <span className="text-sm text-muted-foreground">无</span>,
      title: "默认可担任",
      width: 180,
    },
    {
      dataIndex: "skills",
      render: (skills: string[]) => skills.length > 0 ? <div className="flex flex-wrap gap-1">{skills.map((skill) => <Tag color="grey" key={skill} size="small" type="ghost">{skill}</Tag>)}</div> : <span className="text-sm text-muted-foreground">未填写</span>,
      title: "典型技能",
    },
    { dataIndex: "memberCount", render: (count: number) => `${count} 人`, title: "在职人数", width: 100 },
    { align: "right", fixed: "right", render: (_value: unknown, position: PositionView) => <PositionDialog position={position} />, title: "操作", width: 110 },
  ], []);
  if (query.isPending) return <LoadingPanel rows={3} />;
  if (query.isError) return <ErrorPanel error={query.error} onRetry={() => query.refetch()} title="无法加载岗位" />;
  const items = query.data;
  return <section aria-labelledby="administration-positions-title" className="administration-surface administration-teams">
    <header className="administration-surface__header">
      <div className="administration-surface__heading">
        <h2 id="administration-positions-title">岗位</h2>
        <p>组织维护的岗位目录，与飞书同步的「职位名称」分开：职位名称只用于展示，岗位用于派单与 Agent 推理。</p>
      </div>
      <div className="administration-surface__header-actions">
        <Tag color="grey" type="light">{items.length} 个岗位</Tag>
        <PositionPresetDialog existing={items} />
        <PositionDialog />
      </div>
    </header>
    {items.length === 0 ? <div className="administration-surface__empty"><strong>还没有岗位</strong><p>可「从预设添加」常见的软件研发岗位，或手动添加；之后在「成员」中为每个人设置。</p></div> : <>
      <div className="administration-teams__table hidden md:block"><Table columns={columns} dataSource={items} pagination={false} rowKey="id" scroll={{ x: 760, y: "var(--yfp-table-body-max-height)" }} /></div>
      <div className="administration-teams__mobile-list grid gap-3 md:hidden">
        {items.map((position) => <article className="administration-teams__mobile-item" key={position.id}>
          <strong>{position.name} <ArchivedTag archived={position.archived} /></strong>
          <span className="text-xs text-muted-foreground">{position.memberCount} 人 · {position.defaultDuties.map((duty) => dutyLabels[duty]).join("、") || "无默认可担任角色"}</span>
          <PositionDialog position={position} />
        </article>)}
      </div>
    </>}
  </section>;
}

function GradesSection() {
  const keys = useCatalogKeys();
  const query = useQuery({ queryKey: keys.grades, queryFn: api.grades });
  const columns = useMemo<ColumnProps<GradeView>[]>(() => [
    {
      dataIndex: "name",
      render: (_value: unknown, grade: GradeView) => <div className="flex flex-col">
        <span className="flex items-center gap-2 font-medium">{grade.name}<ArchivedTag archived={grade.archived} /></span>
        {grade.description ? <span className="text-xs text-muted-foreground">{grade.description}</span> : null}
      </div>,
      title: "职级",
    },
    { dataIndex: "rank", title: "序位", width: 100 },
    { dataIndex: "memberCount", render: (count: number) => `${count} 人`, title: "在职人数", width: 100 },
    { align: "right", fixed: "right", render: (_value: unknown, grade: GradeView) => <GradeDialog grade={grade} nextRank={0} />, title: "操作", width: 110 },
  ], []);
  if (query.isPending) return <LoadingPanel rows={3} />;
  if (query.isError) return <ErrorPanel error={query.error} onRetry={() => query.refetch()} title="无法加载职级" />;
  const items = query.data;
  const nextRank = items.length > 0 ? Math.min(1000, Math.max(...items.map((grade) => grade.rank)) + 1) : 1;
  return <section aria-labelledby="administration-grades-title" className="administration-surface administration-teams">
    <header className="administration-surface__header">
      <div className="administration-surface__heading">
        <h2 id="administration-grades-title">职级</h2>
        <p>按资深程度从高到低排列，序位不能重复。</p>
      </div>
      <div className="administration-surface__header-actions">
        <Tag color="grey" type="light">{items.length} 个职级</Tag>
        <GradeDialog nextRank={nextRank} />
      </div>
    </header>
    {items.length === 0 ? <div className="administration-surface__empty"><strong>还没有职级</strong><p>例如 P4–P8，或初级、中级、高级、专家。</p></div> : <>
      <div className="administration-teams__table hidden md:block"><Table columns={columns} dataSource={items} pagination={false} rowKey="id" scroll={{ y: "var(--yfp-table-body-max-height)" }} /></div>
      <div className="administration-teams__mobile-list grid gap-3 md:hidden">
        {items.map((grade) => <article className="administration-teams__mobile-item" key={grade.id}>
          <strong>{grade.name} <ArchivedTag archived={grade.archived} /></strong>
          <span className="text-xs text-muted-foreground">序位 {grade.rank} · {grade.memberCount} 人</span>
          <GradeDialog grade={grade} nextRank={nextRank} />
        </article>)}
      </div>
    </>}
  </section>;
}

export function PositionGradeSettings() {
  return <div className="grid gap-4">
    <PositionsSection />
    <GradesSection />
  </div>;
}
