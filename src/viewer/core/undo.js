// 命令栈：添置 / 挪动 / 删除注记全部走命令对象，do 与 undo 严格互逆。
// 连步撤回按逆序回放逆命令，回退后仓库状态与最初逐字节一致，画布不留幽灵标记。

export class CommandStack {
  constructor(store) {
    this.store = store;
    this.undoStack = [];
    this.redoStack = [];
  }

  get canUndo() { return this.undoStack.length > 0; }
  get canRedo() { return this.redoStack.length > 0; }

  execute(cmd) {
    cmd.do(this.store);
    this.undoStack.push(cmd);
    this.redoStack.length = 0;
    return cmd;
  }

  undo() {
    const cmd = this.undoStack.pop();
    if (!cmd) return null;
    cmd.undo(this.store);
    this.redoStack.push(cmd);
    return cmd;
  }

  redo() {
    const cmd = this.redoStack.pop();
    if (!cmd) return null;
    cmd.do(this.store);
    this.undoStack.push(cmd);
    return cmd;
  }
}

// —— 命令工厂：每条命令都携带完整的正向/逆向操作 ——

export function addMarkerCmd(marker) {
  const frozen = { ...marker };
  return {
    label: `add ${marker.id}`,
    do: (s) => s.put(frozen),
    undo: (s) => s.delete(frozen.id),
  };
}

export function moveMarkerCmd(id, from, to) {
  return {
    label: `move ${id}`,
    do: (s) => s.setPosition(id, to.x, to.y),
    undo: (s) => s.setPosition(id, from.x, from.y),
  };
}

export function removeMarkerCmd(marker) {
  const frozen = { ...marker };
  return {
    label: `remove ${marker.id}`,
    do: (s) => s.delete(frozen.id),
    undo: (s) => s.put(frozen),
  };
}
