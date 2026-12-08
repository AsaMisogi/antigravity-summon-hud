import {App,applyDocumentTheme,applyHostStyleVariables} from '@modelcontextprotocol/ext-apps';
import {ResultSchema} from '@modelcontextprotocol/core';

// 聊天重载会重放旧工具结果。只监听这张卡的按钮，绝不在工具回包时打开右栏。
const {version,uri} = window.__SUMMON_LAUNCHER__;
const button = document.getElementById('open-summon');
const status = document.getElementById('launcher-status');
const guide = '无法从这里打开右栏。请在对话右侧选择「+ → 插件 → agy召唤符」。';
const app = new App({name:'summon-hud-launcher',title:'agy召唤符',version},{},{autoResize:true});
function theme(context) {
  if (context?.theme) applyDocumentTheme(context.theme);
  if (context?.styles?.variables) applyHostStyleVariables(context.styles.variables);
}
app.onhostcontextchanged = theme;
const ready = app.connect(undefined,{timeout:6000}).then(() => {
  theme(app.getHostContext());
  return true;
}, () => false);
button.addEventListener('click',async () => {
  button.disabled = true;
  button.textContent = '正在打开…';
  status.textContent = '';
  try {
    if (!await ready) throw Error('宿主未连接');
    const result = await app.request({method:'com.google.antigravity/toggle-aux-pane',
      params:{tabType:'sidecarView',uri}},ResultSchema,{timeout:5000});
    status.textContent = result.isError ? guide : '';
  } catch { status.textContent = guide; }
  finally {
    button.disabled = false;
    button.textContent = '打开 agy召唤符';
  }
});
