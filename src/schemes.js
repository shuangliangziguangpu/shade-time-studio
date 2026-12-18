import { area, deserialize, serialize } from './engine/index.js';

const key = 'shadetime.schemes.v1';
const capacity = 8;

function checkedName(name) {
  const value = name.trim();
  if (!value || value.length > 32) throw Error('请输入 1–32 字的方案名');
  return value;
}

// Detect accidental edits, including edits that still describe valid geometry.
// The checksum is local to the browser and is not an authentication mechanism.
async function checksum(json) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(json));
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
}

export function createSchemeLibrary(storage) {
  let memory = [];
  if (storage === undefined) {
    try { storage = globalThis.localStorage; } catch { storage = null; }
  }
  function read() {
    if (storage) {
      try {
        const items = JSON.parse(storage.getItem(key) ?? '[]');
        if (!Array.isArray(items) || items.length > capacity || items.some(item =>
          !item || typeof item.id !== 'string' || typeof item.name !== 'string' ||
          !Number.isSafeInteger(item.timestamp) || Math.abs(item.timestamp) > 8.64e15))
          throw Error('方案索引损坏');
        memory = items;
      } catch {
        storage = null;
      }
    }
    return memory;
  }
  function write(items) {
    memory = items;
    try { storage?.setItem(key, JSON.stringify(items)); } catch { storage = null; }
  }
  function find(id) {
    const item = read().find(row => row.id === id);
    if (!item) throw Error('找不到该方案，请重新打开方案库');
    return item;
  }
  return {
    get persistent() { return !!storage; },
    list: () => read().map(({ id, name, timestamp, summary }) => ({ id, name, timestamp, summary })),
    async save(name, scene) {
      const json = serialize(scene);
      const item = {
        id: crypto.randomUUID(), name: checkedName(name), timestamp: Date.now(),
        summary: `${scene.neighbors.length} 栋邻楼 · A ${area(scene.a)} ㎡ / B ${area(scene.b)} ㎡`,
        json, checksum: await checksum(json),
      };
      const items = read();
      if (items.length >= capacity) throw Error('最多保存 8 个方案，请先删除一个');
      write([item, ...items]);
      return item.id;
    },
    async load(id) {
      const item = find(id);
      const scene = deserialize(item.json);
      if (await checksum(item.json) !== item.checksum) throw Error('方案原文已变更，无法载入');
      return scene;
    },
    rename(id, name) {
      const item = find(id);
      item.name = checkedName(name);
      write(memory);
    },
    remove(id) {
      write(read().filter(item => item.id !== id));
    },
  };
}

export function setupSchemes(currentScene, loadScene) {
  const library = createSchemeLibrary();
  const dialog = document.querySelector('#scheme-library'), form = dialog.querySelector('form');
  const name = form.elements.schemeName, message = dialog.querySelector('[role=status]');
  const list = dialog.querySelector('ol');
  const format = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' });
  function render() {
    message.textContent = '';
    const items = library.list();
    dialog.querySelector('small').textContent = `${library.persistent ? '本机浏览器' : '仅本页临时保存'} · ${items.length} / ${capacity}`;
    list.replaceChildren();
    if (!items.length) message.textContent = '暂无收藏。为当前场景命名后即可保存。';
    for (const item of items) {
      const row = document.createElement('li');
      row.innerHTML = '<div><input maxlength="32" aria-label="修改方案名称"><span></span></div>' +
        '<button data-load>载入</button><button data-delete>删除</button>';
      const title = row.querySelector('input');
      title.value = item.name;
      title.onchange = () => {
        try {
          library.rename(item.id, title.value);
          item.name = title.value = title.value.trim();
          message.textContent = '已更新名称';
        } catch (error) {
          title.value = item.name;
          message.textContent = error.message;
        }
      };
      row.querySelector('span').textContent = format.format(item.timestamp) + ' · ' + item.summary;
      row.querySelector('[data-load]').onclick = async () => {
        try {
          loadScene(await library.load(item.id));
          dialog.close();
        } catch (error) {
          message.textContent = error.message;
        }
      };
      row.querySelector('[data-delete]').onclick = () => {
        if (!confirm(`删除本地方案「${item.name}」？`)) return;
        library.remove(item.id);
        render();
      };
      list.append(row);
    }
  }
  document.querySelector('#schemes').onclick = () => {
    render();
    name.value = document.querySelector('#preset').selectedOptions[0].textContent;
    dialog.showModal();
    name.select();
  };
  dialog.querySelector('[data-close]').onclick = () => dialog.close();
  form.onsubmit = async event => {
    event.preventDefault();
    try {
      await library.save(name.value, currentScene());
      render();
      message.textContent = '方案已保存';
    } catch (error) {
      message.textContent = error.message;
    }
  };
}
