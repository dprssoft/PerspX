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
      // Middle of the part's solid mesh (tapered boxes are built around the joint, not centred on it)
      const v = w.cameraController.target.clone();
      if (part) {
        const mesh = part.children.find((c: any) => c.userData.isBaseMesh);
        mesh.geometry.computeBoundingBox();
        mesh.geometry.boundingBox.getCenter(v).applyMatrix4(mesh.matrixWorld);
      } else {
        bone.getWorldPosition(v);
      }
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

async function drag(page: Page, from: { x: number; y: number }, dx: number, dy: number) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(from.x + (dx * i) / 12, from.y + (dy * i) / 12);
  await page.mouse.up();
}

test('mannequin: drag body parts directly (one gesture, no gizmo)', async ({ page }) => {
  await addMannequin(page);
  // Front view so both hands are visible
  await page.evaluate(() => {
    const cc = (window as any).cameraController;
    cc.applyState(cc.target.clone().set(0.4, 1.2, 3.3), cc.target.clone().set(0, 0.95, 0));
    cc.update();
  });
  await page.waitForTimeout(300);
  await page.mouse.click(720, 880); // nothing selected

  // Press-and-drag the forearm of an unselected figure: selects it and bends the elbow
  await drag(page, await screenPos(page, 'forearm.L'), 0, -60);
  const elbow = await page.evaluate(() => {
    const ps = (window as any).poseSystem;
    return [ps.getActive()?.joint, Math.round(ps.getJointDegrees()[0])];
  });
  expect(elbow[0]).toBe('forearm.L');
  expect(elbow[1]).toBeLessThan(-30);

  // Drag the other hand: IK moves it, the shoulder stays put
  const shoulder = await jointWorld(page, 'upperArm.R');
  const before = await jointWorld(page, 'hand.R');
  await drag(page, await screenPos(page, 'hand.R'), -60, -140);
  const after = await jointWorld(page, 'hand.R');
  expect(after[1]).toBeGreaterThan(before[1] + 0.2);
  expect(await jointWorld(page, 'upperArm.R')).toEqual(shoulder);

  // Undo steps back one drag
  await page.keyboard.press('Control+z');
  expect((await jointWorld(page, 'hand.R'))[1]).toBeCloseTo(before[1], 3);

  // With the Rotate tool, rings appear on the selected joint but other parts stay clickable
  await page.keyboard.press('r');
  const chest = await screenPos(page, 'spine');
  await page.mouse.click(chest.x, chest.y - 25);
  expect(await page.evaluate(() => (window as any).poseSystem.getActive()?.joint)).toBe('spine');
});

test('mannequin: a forearm can be dragged out of its bend plane (shoulder twists)', async ({ page }) => {
  await addMannequin(page);
  await page.evaluate(() => {
    const cc = (window as any).cameraController;
    cc.applyState(cc.target.clone().set(0.4, 1.2, 3.3), cc.target.clone().set(0, 0.95, 0));
    cc.update();
  });
  await page.waitForTimeout(300);
  await page.mouse.click(720, 880);
  // The elbow alone only bends forward; dragging the forearm straight out to the side
  // twists the upper arm so the forearm can point there
  await drag(page, await screenPos(page, 'forearm.L'), 150, -40);
  const elbow = await jointWorld(page, 'forearm.L');
  const wrist = await jointWorld(page, 'hand.L');
  const len = Math.hypot(wrist[0] - elbow[0], wrist[1] - elbow[1], wrist[2] - elbow[2]);
  expect((wrist[0] - elbow[0]) / len).toBeGreaterThan(0.8); // pointing outward (+X is the figure's left)
});

test('mannequin: hips drag keeps feet planted, presets, duplicate keeps the pose', async ({ page }) => {
  await addMannequin(page);
  await page.mouse.click(720, 880);
  const footBefore = await jointWorld(page, 'foot.L');
  await drag(page, await screenPos(page, 'pelvis'), 0, 80);
  expect((await jointWorld(page, 'pelvis'))[1]).toBeLessThan(0.85);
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
