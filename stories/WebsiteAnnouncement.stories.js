import html from './fixtures/workspaceBrowserReview.generated/website-announcement.html?raw';
export default {title:'Website/Announcement',parameters:{layout:'fullscreen'}};
export const Editor = {render:()=>{
  const frame=document.createElement('iframe');
  frame.title='Website announcement editor';
  frame.style.cssText='width:100%;height:100vh;border:0';
  frame.setAttribute('sandbox','allow-scripts');
  frame.srcdoc=html;
  return frame;
}};
