import { describe, expect, it, vi } from "vitest";
import { CommandError } from "../src/main/commandError";
import { acc, flush, h, jobAnswer, jobSet, seedProfile, useEmployeeHarness } from "./employeeHarness";
useEmployeeHarness();
async function staff() { seedProfile("acc-a", "Writer"); return h.svc.createFromAccount({ name: "Writer", accountId: "acc-a" }); }
const choices = [{ options: ["Gentle spin", "Still image"] }];
async function answer(id: string) { h.jobs.get(id)!.choices = choices; await jobAnswer(id, "Please select an option"); }
describe("H53-05 opted-in task continuations", () => {
 it("off waits; on makes a new turn once in the same conversation, carries original task, persists origin/count and stops at six", async () => {
  const e = await staff();
  const off = h.tasks.assign({ employee: e.id, prompt: "Animate gently" }); await flush();
  await answer(h.created[0].id);
  expect(h.tasks.get(off.code)).toMatchObject({ state: "done", autonomous: false, autoReplyCount: 0, turnCount: 1 });
  const t = h.tasks.assign({ employee: e.id, prompt: "Animate gently", autonomous: true }); await flush();
  for (let i=0; i<7; i++) {
   const current = h.created.at(-1)!; await answer(current.id);
   const count = Math.min(i+1,6);
   expect(h.tasks.get(t.code).autoReplyCount).toBe(count);
   if (i<6) {
    expect(h.created.at(-1)!.conversationId).toBe(`mc_${h.created[1].id}`);
    expect(h.created.at(-1)!.prompt).toContain("Animate gently");
    expect(h.store.lastTurn(t.seq)!.origin).toBe("autonomous");
    const before = h.created.length;
    h.tasks.onJob(h.jobs.get(current.id)!); await flush();
    expect(h.created).toHaveLength(before);
   }
  }
  expect(h.tasks.get(t.code)).toMatchObject({ state: "done", turnCount: 7, autoReplyCount: 6 });
  const events = h.tasks.detail(t.code).turns;
  expect(events.filter(t => t.origin === "autonomous")).toHaveLength(6);
 });
 it("cancel stops the automatic turn and a late answer does not restart it", async () => {
  const e=await staff(); const t=h.tasks.assign({ employee:e.id,prompt:"Animate",autonomous:true }); await flush();
  await answer(h.created[0].id); h.tasks.cancel(t.code); await flush();
  expect(h.tasks.get(t.code).state).toBe("cancelled");
  const before=h.created.length; await answer(h.created.at(-1)!.id); expect(h.created).toHaveLength(before);
 });
 it("opt-in is part of idempotency and invalid opt-in is refused", async () => {
  const e=await staff(); const input={ employee:e.id,prompt:"Animate",idempotencyKey:"autonomy-1",autonomous:false };
  h.tasks.assign(input);
  expect(()=>h.tasks.assign({...input,autonomous:true})).toThrow("Idempotency-Key");
  expect(()=>h.tasks.assign({...input,autonomous:"yes"})).toThrow("Tự quyết không hợp lệ");
 });
 it("a stopped app at terminal completion rolls back both turn/task, and recovery finishes without a duplicate send", async () => {
  const e=await staff(); const t=h.tasks.assign({employee:e.id,prompt:"Animate"}); await flush();
  const original=h.store.updateTask.bind(h.store);
  const spy=vi.spyOn(h.store,"updateTask").mockImplementation((seq,patch,at)=>{if(patch.state==="done") throw new Error("simulated stop");return original(seq,patch,at);});
  await jobAnswer(h.created[0].id,"All done");
  expect(spy).toHaveBeenCalledWith(t.seq,expect.objectContaining({state:"done"}),h.now);
  spy.mockRestore();
  expect(h.store.lastTurn(t.seq)!.state).toBe("running");
  expect(h.tasks.get(t.code).state).toBe("running");
  h.restart(); h.tasks.recover(); await flush();
  expect(h.tasks.get(t.code)).toMatchObject({state:"done",autoReplyCount:0});
  expect(h.created).toHaveLength(1);
 });
 it("recovery of an active automatic turn retains its count and does not send another job", async () => {
  const e=await staff(); const t=h.tasks.assign({employee:e.id,prompt:"Animate",autonomous:true}); await flush(); await answer(h.created[0].id);
  const before=h.created.length; h.restart(); h.tasks.recover(); await flush();
  expect(h.created).toHaveLength(before); expect(h.tasks.get(t.code)).toMatchObject({autoReplyCount:1,state:"running"});
  await jobAnswer(h.created.at(-1)!.id,"Done"); expect(h.tasks.get(t.code).state).toBe("done");
 });
 it("automatic continuation rejected by the conversation never falls back to a new conversation", async () => {
  const e=await staff(); const t=h.tasks.assign({employee:e.id,prompt:"Animate",autonomous:true}); await flush();
  h.createFails=new CommandError("Conversation unavailable","not_found"); await answer(h.created[0].id);
  expect(h.created).toHaveLength(1); expect(h.tasks.get(t.code).state).toBe("failed");
 });
 it("an account change while the automatic turn waits fails it rather than opening a different conversation", async () => {
  const e=await staff(); const t=h.tasks.assign({employee:e.id,prompt:"Animate",autonomous:true}); await flush();
  const id=h.created[0].id;
  await jobSet(id,"submitted",{accountId:"acc-a",submitIntentAt:h.now,acceptedAt:h.now});
  acc("acc-a").state="needs_login";
  await jobSet(id,"completed",{resultText:"Choose an option",choices,conversationId:"mc_original"});
  expect(h.created).toHaveLength(1);
  const sw=await h.svc.swap(e.id,"acc-b");expect(sw.state).toBe("done"); await flush();
  expect(h.created).toHaveLength(1); expect(h.tasks.get(t.code).state).toBe("failed");
 });

});
