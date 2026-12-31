"use strict";
// Independent synthetic fixtures only, no website or real account data.
module.exports = {
 pages1: [[{id:"1000000000000001",name:"fixture-one",cost:90,orders:0},{id:"1000000000000002",name:"fixture-two",cost:65,orders:1}],[{id:"1000000000000003",name:"fixture-three",cost:50,orders:0}]],
 pages2: [[{id:"1000000000000001",name:"fixture-one",cost:92,orders:0},{id:"1000000000000002",name:"fixture-two",cost:65,orders:1}],[{id:"1000000000000003",name:"fixture-three",cost:78,orders:0}]],
 expectedPageTrail:[2,1],
 permittedEffects:["pagination","local-storage","local-notification","local-popup","monitor-reload"]
};
