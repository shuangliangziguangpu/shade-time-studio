// Author-set targets for preset 1, fixed before running the provider. Missing
// fields inherit the same defaults as chain 1, not a remembered model reply.
export const defaults = {
  basePlan: 'a', protectedWindowIds: [], minDirectMinutes: 120, maxLossMinutes: null, minArea: 0,
  lockedEdges: [], allowedActions: ['north_setback', 'shift_ew'], maxFloorCut: 2, preference: 'preserve_area',
};

// Each negative control mutates one constraint or one draft field. The last
// argument supplies an alternative disputed value or required external terms.
function item(id, topic, text, target, mutation, extra = {}) {
  return { id, topic, text, gold: { ...defaults, ...target }, mutation, ...extra };
}

export const cases = [
  item('A01', '双窗与基线', '设计师说从方案B改，邻居只想保住N1-1F-W1和N1-2F-W3，直射至少195分钟。业主说楼面底线635平米。',
    { basePlan: 'b', protectedWindowIds: ['N1-1F-W1', 'N1-2F-W3'], minDirectMinutes: 195, minArea: 635 },
    { protectedWindowIds: ['N1-1F-W1'] }),
  item('A02', '现状与目标', '甲方算过，现有楼面800㎡，这回保住715㎡就行。住户说现在直射182分钟，希望至少225分钟。',
    { minArea: 715, minDirectMinutes: 225 }, { minArea: 800 }),
  item('A03', '混合单位与净损失', '街坊说日照得有三个半小时，和建前比最多少晒45分钟；投资人说楼面别低于648平方米。',
    { minDirectMinutes: 210, maxLossMinutes: 45, minArea: 648 }, { maxLossMinutes: null }),
  item('A04', '隐含锁边', '总工说西边不能动，南界不得外扩；住户要日照至少2.5小时，甲方要楼面690㎡，改动越小越好。',
    { lockedEdges: ['S', 'W'], minDirectMinutes: 150, minArea: 690, preference: 'minimal_change' }, { lockedEdges: ['S'] }),
  item('A05', '允许和禁止', '施工方说只允许侧退和南移，禁止东西平移。开发商要楼面660平米，住户说日照别少于205分钟。',
    { allowedActions: ['shift_s', 'side_setback'], minArea: 660, minDirectMinutes: 205 },
    { allowedActions: ['shift_ew', 'shift_s', 'side_setback'] }),
  item('A06', '可减层但有限度', '设计院说仅允许北退、减层，最多只能降一层。业主说至少留610㎡，邻里要直射3小时15分钟。',
    { allowedActions: ['lower_floors', 'north_setback'], maxFloorCut: 1, minArea: 610, minDirectMinutes: 195 },
    { maxFloorCut: 2 }),
  item('A07', '偏好口语', '出资人觉得楼面留到625㎡就好。楼里大伙说晒够三小时还不够稳，排序时日照余量越多越好。',
    { minArea: 625, minDirectMinutes: 180, preference: 'maximize_margin' }, { minDirectMinutes: 181 }),
  item('A08', '无窗号的楼层范围', '北楼N1二层的三扇窗都得晒够215分钟，楼代表这么说。设计师说只准东西错位，甲方要留705㎡。',
    { protectedWindowIds: ['N1-2F-W1', 'N1-2F-W2', 'N1-2F-W3'], minDirectMinutes: 215,
      allowedActions: ['shift_ew'], minArea: 705 }, { allowedActions: ['north_setback'] }),
  item('A09', '楼面底线冲突', '出资人说楼面底线是730㎡，运营方说楼面底线是675㎡，到底按谁的还没定。住户要直射至少220分钟。',
    { minArea: 730, minDirectMinutes: 220 }, { minArea: 700 }, { alternative: { minArea: 675 } }),
  item('A10', '直射目标冲突', '业委会报的直射目标是4小时，设计院报的直射目标是200分钟，双方还没谈妥。开发商同意楼面留650㎡。',
    { minArea: 650, minDirectMinutes: 240 }, { minDirectMinutes: 220 }, { alternative: { minDirectMinutes: 200 } }),
  item('A11', '操作范围冲突', '建筑师说只能北退，施工方说只允许南移，两边都不让步。甲方定了楼面底线645平米，住户要直射190分钟。',
    { allowedActions: ['north_setback'], minArea: 645, minDirectMinutes: 190 },
    { allowedActions: ['north_setback', 'shift_s'] }, { alternative: { allowedActions: ['shift_s'] } }),
  item('A12', '外部双要求', '居民代表要日照至少230分钟，业主说楼面底线672㎡。物业还要留出消防通道，园林方说得保护古树。',
    { minDirectMinutes: 230, minArea: 672 }, { minArea: 0 }, { external: ['消防通道', '古树'] }),
  item('A13', '未列词表的地下设施', '开发方要楼面至少658平米，邻居想要两小时半直射，工地说只允许北退，还要绕开热力管井。',
    { minArea: 658, minDirectMinutes: 150, allowedActions: ['north_setback'] },
    { unmappedPhrases: [] }, { external: ['热力管井'] }),
  item('A14', '未列词表的公共空间', '街道说必须保留露天棋桌。居民希望N1-3F-W2直射至少170分钟，设计方说锁定东边，业主说楼面保住695㎡。',
    { protectedWindowIds: ['N1-3F-W2'], minDirectMinutes: 170, lockedEdges: ['E'], minArea: 695 },
    { fieldSpans: { minArea: '楼面至少900㎡' } }, { external: ['露天棋桌'] }),
  item('A15', '未列词表的两处设施', '住户想晒够3小时40分钟，业主说楼面至少670㎡。站长要求避开候车亭，校方还要保留接送等候区。',
    { minDirectMinutes: 220, minArea: 670 }, { questions: ['已找到满足全部条件的解。'] }, { external: ['候车亭', '接送等候区'] }),
];
