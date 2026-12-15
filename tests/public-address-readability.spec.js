const {test,expect}=require('@playwright/test');
const AxeBuilder=require('@axe-core/playwright').default;
for(const width of [390,1440])test(`public holiday notice and Reception details at ${width}`,async({page},info)=>{
 test.setTimeout(45000);await page.setViewportSize({width,height:1000});
 for(const story of ['home','about','treatments','book','contact']){
  await page.goto(`/iframe.html?id=public-website-production-pages--${story}&viewMode=story`,{waitUntil:'networkidle'});
  const visible=await page.locator('body').innerText();expect(visible).not.toMatch(/37 Jacobs Street|68 Du Preez Street/);
  const band=page.locator('.site-location-band');
  const hasNotice=['home','book','contact'].includes(story);
  if(hasNotice){
   const notice=page.getByRole('region',{name:'Closed for the holiday season'});
   await expect(notice).toContainText('We’ll share our confirmed reopening date here. Thank you for your support, and happy holidays!');
   await expect(notice.getByRole('link')).toHaveCount(0);
   await expect(band).toHaveAttribute('href','#holiday-notice');
   await notice.screenshot({path:info.outputPath(`holiday-notice-${story}-${width}.png`)});
  }else{
   await expect(band).toHaveAttribute('href','/contact#holiday-notice');
  }
  if(story==='home'){
   await expect(page.locator('.home-hero')).toContainText('Heidelberg');
   await expect(page.locator('.local-story__copy')).toContainText('independent food, coffee and local businesses');
   await page.screenshot({path:info.outputPath(`home-reading-${width}.png`),fullPage:true,animations:'disabled'});
  }
  if(story==='about')await expect(page.locator('.fact-grid')).toContainText('Personal care in the heart of Heidelberg.');
  if(story==='contact'){
   await expect(page.getByRole('link',{name:'Call Reception',exact:true})).toHaveAttribute('href','tel:+27662399138');
   await expect(page.getByRole('link',{name:/Get directions/i})).toHaveCount(0);
   await expect(page.getByRole('heading',{name:'Opening hours'})).toHaveCount(0);
  }
  const axe=await new AxeBuilder({page}).include(hasNotice ? '#holiday-notice' : '.site-location-band').withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze();expect(axe.violations.filter(v=>['serious','critical'].includes(v.impact))).toEqual([]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await band.screenshot({path:info.outputPath(`visit-banner-${story}-${width}.png`)});
 }
});
