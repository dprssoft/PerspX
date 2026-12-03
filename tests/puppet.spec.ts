import { test, expect, type Page } from '@playwright/test';

// Uses the dev-only globals set in +page.svelte (window.sceneManager, cameraController, poseSystem).

async function addMannequin(page: Page): Promise<string> {
  await page.goto('/');
  await page.waitForFunction(() => (window as any).sceneManager && (window as any).poseSystem);
  await page.getByRole('button', { name: 'Mannequin' }).click();
  await page.evaluate(() => {
    const cc = (window as any).cameraController;
    cc.applyState(cc.target.clone().set(2.2, 1.6, 2.6), cc.target.clone().set(0, 0.95, 0));
    cc.update();
  });
  await page.waitForTimeout(300); // let a frame render with the new camera
  return page.evaluate(() =>
    (window as any).sceneManager.getAllObjects().find((o: any) => o.meta.type === 'puppet').id
  );
}

/** Screen position of a joint (or the middle of its body part). */
async function screenPos(page: Page, joint: string, partCenter = true) {
  return page.evaluate(
    ([name, usePart]) => {
      const w = window as any;
      const p = w.sceneManager.getAllObjects().find((o: any) => o.meta.type === 'puppet');
      let bone: any = null;
      p.object.traverse((c: any) => { if (!bone && c.userData.jointName === name) bone = c; });
      const part = usePart ? bone.children.find((c: any) => c.userData.isPuppetPart && !c.userData.isJointBall) : null;
      const cam = w.cameraController.camera;
      cam.updateMatrixWorld();
      const v = (part ?? bone).getWorldPosition(w.cameraController.target.clone());
      v.project(cam);
      const r = document.querySelector('canvas')!.getBoundingClientRect();
      return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height };
    },
    [joint, partCenter] as const
  );
}

async function jointWorld(page: Page, joint: string): Promise<number[]> {
  return page.evaluate((name) => {
    const w = window as any;
    const p = w.sceneManager.getAllObjects().find((o: any) => o.meta.type === 'puppet');
    let bone: any = null;
    p.object.traverse((c: any) => { if (!bone && c.userData.jointName === name) bone = c; });
    p.object.updateMatrixWorld(true);
    return bone.getWorldPosition(w.cameraController.target.clone()).toArray();
  }, joint);
}

test('mannequin: add, select a joint by clicking, limits', async ({ page }) => {
  await addMannequin(page);
  const parts = await page.evaluate(() => {
    const p = (window as any).sceneManager.getAllObjects().find((o: any) => o.meta.type === 'puppet');
    let bones = 0;
    p.object.traverse((c: any) => { if (c.isBone) bones++; });
    return bones;
  });
  expect(parts).toBe(22);

  // First click selects the figure (if needed), the next one picks the body part
  const pt = await screenPos(page, 'forearm.L');
  await page.mouse.click(pt.x, pt.y);
  let active = await page.evaluate(() => (window as any).poseSystem.getActive());
  if (!active) {
    await page.mouse.click(pt.x, pt.y);
    active = await page.evaluate(() => (window as any).poseSystem.getActive());
  }
  expect(active?.joint).toBe('forearm.L');

  // The elbow only bends forward, up to 150°
  const deg = await page.evaluate(() => {
    const ps = (window as any).poseSystem;
    ps.setJointAxis(0, -200);
    const a = ps.getJointDegrees()[0];
    ps.setJointAxis(0, 45);
    const b = ps.getJointDegrees()[0];
    return [Math.round(a) + 0, Math.round(b) + 0];
  });
  expect(deg).toEqual([-150, 0]);
});

test('mannequin: drag a hand with IK, then undo', async ({ page }) => {
  const id = await addMannequin(page);
  await page.evaluate((pid) => (window as any).poseSystem.selectJoint(pid, 'hand.L'), id);
  await page.keyboard.press('g');

  const shoulder = await jointWorld(page, 'upperArm.L');
  const before = await jointWorld(page, 'hand.L');
  const start = await screenPos(page, 'hand.L', false);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  for (let i = 1; i <= 15; i++) await page.mouse.move(start.x + i * 6, start.y - i * 12);
  await page.mouse.up();

  const after = await jointWorld(page, 'hand.L');
  expect(after[1]).toBeGreaterThan(before[1] + 0.2); // hand went up
  expect(await jointWorld(page, 'upperArm.L')).toEqual(shoulder); // shoulder stayed put

  await page.keyboard.press('Control+z');
  const undone = await jointWorld(page, 'hand.L');
  expect(undone[1]).toBeCloseTo(before[1], 3);
});

test('mannequin: hips down with feet pinned, presets, pose saved in snapshots', async ({ page }) => {
  const id = await addMannequin(page);
  const footBefore = await jointWorld(page, 'foot.L');
  await page.evaluate((pid) => {
    const ps = (window as any).poseSystem;
    ps.selectJoint(pid, 'pelvis');
    const tc = ps.transformSystem.controls;
    tc.dragging = true;
    tc.dispatchEvent({ type: 'dragging-changed', value: true });
    for (let i = 0; i < 10; i++) { tc.object.position.y -= 0.03; tc.dispatchEvent({ type: 'objectChange' }); }
    tc.dragging = false;
    tc.dispatchEvent({ type: 'dragging-changed', value: false });
  }, id);
  const footAfter = await jointWorld(page, 'foot.L');
  footAfter.forEach((v, i) => expect(v).toBeCloseTo(footBefore[i], 3));

  await page.locator('select').filter({ hasText: 'Choose a pose' }).selectOption('sit');
  const hip = await jointWorld(page, 'thigh.L');
  expect(hip[1]).toBeCloseTo(0.47, 2);

  // Duplicate keeps the pose
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+d');
  const hips = await page.evaluate(() =>
    (window as any).sceneManager.getAllObjects()
      .filter((o: any) => o.meta.type === 'puppet')
      .map((o: any) => {
        let y = 0;
        o.object.traverse((c: any) => { if (c.userData.jointName === 'pelvis') y = c.position.y; });
        return +y.toFixed(3);
      })
  );
  expect(hips).toEqual([0.53, 0.53]);
});
