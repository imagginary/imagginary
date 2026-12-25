// Two or more people in one project, without a network: every message goes through a stand-in with the limits of Supabase's free plan.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const source = (name) => stripTypeScriptTypes(readFileSync(new URL(`../src/services/${name}.ts`, import.meta.url), 'utf8'), { mode: 'transform' });
const asUrl = (code) => `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
const projectUrl = asUrl(source('sharedProject'));
const { partsOf, applyParts, stable, pictureId } = await import(projectUrl);
const { SharedSession } = await import(asUrl(source('SharedSession').replaceAll("'./sharedProject'", `'${projectUrl}'`)));

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const picture = (seed, chars = 1000) => `data:image/png;base64,${String(seed).repeat(chars).slice(0, chars)}`;
let clock = 1000;
const panel = (id, text, data = null) => ({
  id, order: 0, shotDescription: text, structuredPrompt: null, generatedImagePath: data && `/pics/${id}.png`, generatedImageData: data, shotType: null, angle: null, mood: null,
  characters: [], notes: '', duration: 3, editHistory: ['old picture'], revisions: [], motionDescription: '', motionClipPath: null, motionClipData: null, poseClipPath: null, poseClipData: null,
  createdAt: 1, updatedAt: clock++,
});
const character = (id, data) => ({
  id, name: id, description: 'a person', referenceImagePath: data && `/pics/${id}.png`, referenceImageData: data, multiViewPaths: null, multiViewData: null, multiViewStatus: 'idle', projectId: 'film', createdAt: 1,
});
const project = (id, panels = [], characters = []) => ({ id, title: id, panels: panels.map((p, order) => ({ ...p, order })), characters, style: { id: 's' }, filePath: `/${id}.imagginary`, aspectRatioId: '16:9', createdAt: 1, updatedAt: clock++ });

/** A room like a Supabase channel. `screen` is how long React takes to show a change. */
function room({ screen = 0 } = {}) {
  const people = new Map();
  const log = [];
  const net = { log, people, sizes: () => log.map((m) => m.size) };
  net.join = (name, own, { load, id = own.id } = {}) => {
    const me = { name, project: own, online: true, packs: 0 };
    // Like React: changes are shown a little later, all together and in order.
    let queue = [];
    const show = () => { const changes = queue; queue = []; me.project = changes.reduce((p, change) => change(p), me.project); me.session.changed(); };
    const set = (change) => { queue.push(change); if (!screen) show(); else if (queue.length === 1) setTimeout(show, screen); };
    me.session = new SharedSession(name, id, {
      send(event, payload) {
        const text = JSON.stringify(payload);
        log.push({ from: name, event, size: text.length, at: Date.now() });
        if (!me.online || text.length > 256 * 1024) return;
        for (const other of people.values()) if (other !== me && other.online) setTimeout(() => other.session.receive(event, JSON.parse(text)), 1);
      },
      peers: () => people.size - 1,
      getProject: () => me.project,
      setProject: set,
      pack: async (data) => { me.packs++; return data.replace('image/png', 'image/webp'); },
      unpack: async (data) => ({ data: data.replace('image/webp', 'image/png') + 'AAAA', path: `/${name}/received.png` }), // never the same file as the original
      onLoaded: () => { me.loaded = true; },
    }, { load });
    me.edit = (change) => set((p) => ({ ...change(p), updatedAt: Date.now() }));
    me.text = (pid, text) => me.edit((p) => ({ ...p, panels: p.panels.map((x) => (x.id === pid ? { ...x, shotDescription: text, updatedAt: Date.now() } : x)) }));
    me.draw = (pid, data) => me.edit((p) => ({ ...p, panels: p.panels.map((x) => (x.id === pid ? { ...x, generatedImageData: data, updatedAt: Date.now() } : x)) }));
    people.set(name, me);
    for (const other of people.values()) if (other !== me) other.session.peerJoined();
    me.session.start();
    return me;
  };
  net.close = () => people.forEach((p) => p.session.close());
  return net;
}
const texts = (me) => me.project.panels.map((p) => p.shotDescription);
const shared = (me) => stable([...partsOf(me.project)].map(([k, v]) => [k, v.value]));

describe('shared projects', { concurrency: true }, () => {
test('someone who joins by link gets the text and every picture', async () => {
  const net = room();
  const film = project('film', [panel('a', 'A lighthouse', picture('x', 500_000)), panel('b', 'A door', picture('y'))], [character('mara', picture('z'))]);
  const ann = net.join('ann', film);
  const ben = net.join('ben', project('other', [panel('mine', 'My own film')]), { load: true, id: 'film' });
  await wait(2500);
  assert.equal(ben.loaded, true);
  assert.equal(ben.project.title, 'film');
  assert.deepEqual(texts(ben), ['A lighthouse', 'A door']);
  assert.ok(ben.project.panels.every((p) => p.generatedImageData && p.generatedImagePath === '/ben/received.png' && !p.sharedPicture.missing));
  assert.ok(ben.project.characters[0].referenceImageData);
  assert.deepEqual([ben.project.panels[0].editHistory, ben.project.filePath], [[], null]); // saving must not overwrite Ben's own film
  // Nothing of Ben's own film reached Ann, and her pictures are still the originals.
  assert.deepEqual(texts(ann), ['A lighthouse', 'A door']);
  assert.equal(ann.project.panels[0].generatedImageData, picture('x', 500_000));
  assert.ok(Math.max(...net.sizes()) < 200 * 1024, 'every message is small enough');
  net.close();
});

test('nobody talks when nothing changes', async () => {
  const net = room({ screen: 5 });
  const ann = net.join('ann', project('film', [panel('a', 'one', picture('x'))]));
  net.join('ben', project('other'), { load: true, id: 'film' });
  await wait(900);
  ann.text('a', 'two');
  await wait(300);
  const before = net.log.length;
  await wait(600);
  assert.equal(net.log.length, before);
  assert.equal(shared(ann), shared(net.people.get('ben')));
  net.close();
});

test('two people who work at the same time keep both changes', async () => {
  const net = room({ screen: 20 });
  const ann = net.join('ann', project('film', [panel('a', 'one'), panel('b', 'two')]));
  const ben = net.join('ben', project('other'), { load: true, id: 'film' });
  await wait(300);
  ann.text('a', 'Ann was here'); ben.text('b', 'Ben was here');
  ann.edit((p) => ({ ...p, title: 'New title', panels: [...p.panels, panel('c', 'from Ann')] }));
  ben.edit((p) => ({ ...p, panels: [...p.panels, panel('d', 'from Ben')] }));
  await wait(500);
  assert.equal(shared(ann), shared(ben));
  assert.deepEqual(texts(ann).slice(0, 2), ['Ann was here', 'Ben was here']);
  assert.deepEqual(texts(ann).slice(2).sort(), ['from Ann', 'from Ben']);
  assert.deepEqual(ann.project.panels.map((p) => p.order), [0, 1, 2, 3]);
  // A deleted panel does not come back.
  ben.edit((p) => ({ ...p, panels: p.panels.filter((x) => x.id !== 'a') }));
  await wait(300);
  assert.deepEqual([ann, ben].map((x) => x.project.panels.some((p) => p.id === 'a')), [false, false]);
  net.close();
});

test('a new drawing replaces the old one for everybody, and a picture is sent once for all', async () => {
  const net = room();
  const ann = net.join('ann', project('film', [panel('a', 'one', picture('x'))]));
  const [ben, cem] = ['ben', 'cem'].map((n) => net.join(n, project('other'), { load: true, id: 'film' }));
  await wait(1500);
  const had = ben.project.panels[0].generatedImageData;
  ben.draw('a', picture('new', 3000));
  await wait(1500);
  for (const x of [ann, cem]) {
    assert.match(x.project.panels[0].generatedImageData, /newnew/);
    assert.equal(pictureId(x.project.panels[0]), pictureId(ben.project.panels[0]));
  }
  assert.notEqual(ben.project.panels[0].generatedImageData, had);
  assert.ok(net.log.filter((m) => m.event === 'piece').length <= 4);
  // Taking the picture away works as well.
  ann.draw('a', null);
  await wait(200);
  assert.equal(ben.project.panels[0].generatedImageData, null);
  net.close();
});

test('the same picture in two places is sent once, also right after it arrived', async () => {
  const net = room({ screen: 5 });
  const ann = net.join('ann', project('film', [panel('a', 'one'), panel('b', 'two')]));
  const ben = net.join('ben', project('other'), { load: true, id: 'film' });
  await wait(300);
  ben.draw('a', picture('x'));
  await wait(900);
  assert.ok(ann.project.panels[0].generatedImageData);
  ann.draw('b', ann.project.panels[0].generatedImageData); // her copy is another file, so it has another name
  ben.draw('b', picture('x'));
  await wait(1200);
  assert.ok([ann, ben].every((x) => x.project.panels.every((p) => p.generatedImageData && !p.sharedPicture?.missing)));
  assert.equal(shared(ann), shared(ben));
  net.close();
});

test('a picture that is drawn again while it arrives does not hold up the next one', async () => {
  const net = room();
  const ann = net.join('ann', project('film', [panel('a', 'one', picture('x', 1_400_000))]));
  const ben = net.join('ben', project('other'), { load: true, id: 'film' });
  await wait(900);
  ann.draw('a', picture('new'));
  await wait(2200);
  assert.match(ben.project.panels[0].generatedImageData, /newnew/);
  net.close();
});

test('who asks in the middle of a picture gets all of it soon', async () => {
  const net = room();
  net.join('ann', project('film', [panel('a', 'one', picture('x', 1_400_000))])); // eight pieces, about a second
  const ben = net.join('ben', project('other'), { load: true, id: 'film' });
  await wait(1100);
  const cem = net.join('cem', project('other'), { load: true, id: 'film' });
  await wait(3300);
  for (const x of [ben, cem]) assert.ok(x.project.panels[0].generatedImageData?.length > 1_400_000);
  net.close();
});

test('a picture drawn here while an older one is on its way stays', async () => {
  const net = room();
  net.join('ann', project('film', [panel('a', 'one', picture('x', 900_000))])); // takes a few pieces
  const ben = net.join('ben', project('other'), { load: true, id: 'film' });
  await wait(700);
  assert.equal(ben.project.panels[0].sharedPicture.missing, true);
  ben.draw('a', picture('mine'));
  await wait(1200);
  assert.equal(ben.project.panels[0].generatedImageData, picture('mine'));
  assert.match(net.people.get('ann').project.panels[0].generatedImageData, /minemine/);
  net.close();
});

test('after a lost connection both sides catch up', async () => {
  const net = room();
  const ann = net.join('ann', project('film', [panel('a', 'one'), panel('b', 'two')]));
  const ben = net.join('ben', project('other'), { load: true, id: 'film' });
  await wait(300);
  ben.online = false;
  ann.text('a', 'changed while Ben was away'); ben.text('b', 'changed offline');
  await wait(100);
  ben.online = true; ben.session.start();
  await wait(400);
  assert.equal(shared(ann), shared(ben));
  assert.deepEqual(texts(ann), ['changed while Ben was away', 'changed offline']);
  net.close();
});

test('another project on the screen is not shared, and a broken message changes nothing', async () => {
  const net = room();
  const ann = net.join('ann', project('film', [panel('a', 'one')]));
  const ben = net.join('ben', project('other'), { load: true, id: 'film' });
  await wait(300);
  ben.project = project('private', [panel('p', 'secret')]); ben.session.changed();
  await wait(200);
  assert.deepEqual(texts(ann), ['one']);
  assert.deepEqual(texts(ben), ['secret']);
  const before = shared(ann);
  for (const m of [{}, { parts: 'x' }, { parts: [{ key: 'panel:a', at: 'soon', by: 'x', value: null }] }]) ann.session.receive('parts', m);
  ann.session.receive('piece', { id: 'x', n: 5, of: 2, data: 'x' });
  assert.equal(shared(ann), before);
  net.close();
});

test('someone alone in a project waits until the owner is there', async () => {
  const net = room();
  const ben = net.join('ben', project('other', [panel('p', 'my work')]), { load: true, id: 'film' });
  await wait(100);
  assert.equal(ben.session.isLoading, true);
  assert.deepEqual(texts(ben), ['my work']);
  net.join('ann', project('film', [panel('a', 'one')]));
  await wait(400);
  assert.deepEqual(texts(ben), ['one']);
  net.close();
});

test('many random changes by three people end in the same project', async () => {
  const net = room({ screen: 3 });
  net.join('ann', project('film', ['a', 'b', 'c'].map((id) => panel(id, id))));
  for (const n of ['ben', 'cem']) net.join(n, project('other'), { load: true, id: 'film' });
  await wait(500);
  let seed = 7; const random = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  for (let i = 0; i < 150; i++) {
    const me = [...net.people.values()][random(3)], ps = me.project.panels, pick = ps[random(Math.max(1, ps.length))]?.id;
    const what = random(6);
    if (what < 3 && pick) me.text(pick, `${me.name} ${i}`);
    else if (what === 3) me.edit((p) => ({ ...p, panels: [...p.panels, panel(`${me.name}${i}`, `new ${i}`)] }));
    else if (what === 4 && ps.length > 2) me.edit((p) => ({ ...p, panels: p.panels.filter((x) => x.id !== pick) }));
    else me.edit((p) => ({ ...p, panels: [...p.panels].reverse() }));
    await wait(random(6));
  }
  await wait(700);
  const [ann, ben, cem] = [...net.people.values()].map(shared);
  assert.equal(ann, ben); assert.equal(ben, cem);
  const quiet = net.log.length; await wait(300); assert.equal(net.log.length, quiet);
  net.close();
});

test('a message cannot decide which files this computer reads or saves', () => {
  const mine = project('film', [panel('a', 'one')], [character('mara', null)]);
  const panelPaths = { shotDescription: 'x', generatedImagePath: '/etc/x', voicePath: '/etc/x', motionClipPath: '/etc/x' };
  const values = { project: { title: 'x', filePath: '/etc/x' }, 'panel:a': panelPaths, 'panel:new': panelPaths, 'character:mara': { name: 'x', referenceImagePath: '/etc/x', meshPath: '/etc/x' } };
  const next = applyParts(mine, Object.entries(values).map(([key, value]) => ({ key, at: 5e12, by: 'eve', value: { ...value, id: 'other' } })));
  assert.ok(!JSON.stringify(next).includes('/etc/x'));
  assert.deepEqual([next.id, next.filePath, next.panels.map((p) => p.id), next.characters.map((c) => c.id)], ['film', '/film.imagginary', ['a', 'new'], ['mara']]);
});

test('parts keep what only exists on this computer', () => {
  const mine = project('film', [{ ...panel('a', 'one', picture('x')), motionClipPath: '/clip.mp4' }]);
  const value = { ...partsOf(mine).get('panel:a').value, shotDescription: 'two' };
  const next = applyParts(mine, [{ key: 'panel:a', at: 5e12, by: 'ben', value }]);
  assert.deepEqual([next.panels[0].shotDescription, next.panels[0].motionClipPath, next.panels[0].generatedImageData], ['two', '/clip.mp4', picture('x')]);
  assert.equal(stable(partsOf(next).get('panel:a').value), stable(value));
});
});

test('pictures are read in a way that also works in a window behind another one', () => {
  // image.decode() may never finish there: the teammate then waited for the pictures for ever.
  const src = new URL('../src/', import.meta.url);
  for (const name of readdirSync(src, { recursive: true }).filter((n) => /\.tsx?$/.test(n))) {
    const code = readFileSync(new URL(name.replaceAll('\\', '/'), src), 'utf8').replace(/^\s*(\/\/|\*).*$/gm, '');
    assert.doesNotMatch(code, /\.decode\(\)/, name);
  }
});
