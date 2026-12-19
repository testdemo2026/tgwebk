// Cache pages only within one command. A later transfer must see cloud deletes.
function transferFolders(api, fail) {
  const pages = new Map();
  async function find(parentId, matches) {
    if(!pages.has(parentId)) pages.set(parentId, {items: [], page: 0});
    const folder = pages.get(parentId);
    let item = folder.items.find(matches);
    while(!item && !folder.end) {
      const result = await api('/userres/v1/file/get_file_list', {parentId, page: folder.page++, pageSize: 50, orderBy: 0, sortType: 0});
      const rows = result.list ?? result.files ?? [];
      if(!Array.isArray(rows) || !rows.length && Number(result.total) > folder.items.length) fail('InvalidList');
      if(rows.length && folder.items.length && rows[0].fileId === folder.items[folder.items.length - 50]?.fileId) fail('InvalidList');
      folder.items.push(...rows);
      folder.end = rows.length < 50 || folder.items.length >= Number(result.total);
      item = rows.find(matches);
    }
    return item;
  }

  async function child(parentId, name) {
    if(typeof name !== 'string' || !name || /[\\/]/.test(name) || name.length > 200 || /^\.+$/.test(name)) fail('Invalid');
    const matches = item => Number(item.resType) === 2 && Number(item.dirType) !== 20 && item.fileName === name;
    const existing = await find(parentId, matches);
    if(existing?.fileId) return String(existing.fileId);
    let created;
    try {
      created = await api('file/create_dir', {parentId, dirName: name, failIfNameExist: true});
    } catch(error) {
      if(error.reason !== 'Rejected') throw error;
      // Another tab may have created the same folder since we listed it.
      pages.delete(parentId);
      const found = await find(parentId, matches);
      if(!found?.fileId) throw error;
      return String(found.fileId);
    }
    if(!created.fileId) {
      pages.delete(parentId);
      const found = await find(parentId, matches);
      if(!found?.fileId) fail('Directory');
      return String(found.fileId);
    }
    pages.get(parentId).items.push({fileId: created.fileId, fileName: name, resType: 2});
    return String(created.fileId);
  }

  async function root(path) {
    if(!path) return [{id: await child('', 'Telegram'), name: 'Telegram'}];
    if(!Array.isArray(path)) fail('Invalid');
    let parent = '';
    const current = [];
    for(const {id} of path) {
      const item = await find(parent, row => String(row.fileId) === id && Number(row.resType) === 2 && Number(row.dirType) !== 20);
      if(!item) fail('Directory');
      current.push({id, name: item.fileName});
      parent = id;
    }
    return current;
  }

  async function contains(rootId, record) {
    if(!record.fileId) return false;
    let info;
    try {
      const detail = await api('file/get_file_detail', {fileId: record.fileId});
      info = detail.fileInfo || detail;
    } catch(error) {
      if(error.reason !== 'Rejected') throw error;
    }
    // A trashed file can still have a detail page. Confirm membership in
    // the live folder tree, including ancestors moved to the recycle bin.
    const parents = typeof info?.fullParentIds === 'string' && info.fullParentIds ?
      info.fullParentIds.split('/').filter(id => id && id !== '0') : record.parents || [record.parentId].filter(Boolean);
    if(rootId && !parents.includes(rootId)) return false;
    let parent = '';
    for(const id of parents) {
      if(!await find(parent, row => String(row.fileId) === id && Number(row.resType) === 2 && Number(row.dirType) !== 20)) return false;
      parent = id;
    }
    return !!await find(parent, row => String(row.fileId) === record.fileId);
  }

  return {child, root, contains};
}

module.exports = {transferFolders};
