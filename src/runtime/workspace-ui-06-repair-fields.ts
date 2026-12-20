/** Browser fragment for progressive manual repair intake. The owner catalog supplies executable choices. */
export const REPAIR_FIELDS = String.raw`
  var previousSubmitLabel;
  function resetRepairFields(ctx){
    var box=ctx.byId("conv-slice-fields"),submit=ctx.byId("conv-submit-btn");
    if(box){
      ctx.clearEl(box);
      box.classList.add("hidden");
    }
    if(submit&&previousSubmitLabel!==undefined)submit.textContent=previousSubmitLabel;
    previousSubmitLabel=undefined;
  }
  function mountRepairChoices(ctx,box,r){
    var choices=mk("div","conv-fields");choices.id="conv-repair-choices";
    [["repo","Kho mã nguồn","targetRepo","repositoryIds"],["checkset","Bộ kiểm thử","checkSetId","checkSetIds"]].forEach(function(cfg){
      var options=r.catalog&&Array.isArray(r.catalog[cfg[3]])?r.catalog[cfg[3]]:[];
      var select=mk("select","conv-input");select.id="conv-repair-"+cfg[0];select.setAttribute("aria-label",cfg[1]);
      var placeholder=mk("option",null,"Chọn "+cfg[1].toLowerCase());placeholder.value="";select.appendChild(placeholder);
      options.forEach(function(value){var option=mk("option",null,value);option.value=value;select.appendChild(option);});
      select.value=options.includes(r[cfg[2]])?r[cfg[2]]:(options.length===1?options[0]:"");r[cfg[2]]=select.value;
      select.addEventListener("change",function(){r[cfg[2]]=select.value;});choices.appendChild(select);
    });
    box.appendChild(choices);
  }
  function mountRepairInput(parent,r,id,label,field){
    var input=mk("input","conv-input");input.id="conv-repair-"+id;input.type="text";input.placeholder=label;input.setAttribute("aria-label",label);input.value=r[field]||"";
    input.addEventListener("input",function(){r[field]=input.value;});parent.appendChild(input);
  }
  function ensureFields(ctx){
    var prompt=ctx.byId("conv-prompt-input"),box=ctx.byId("conv-slice-fields"),submit=ctx.byId("conv-submit-btn"),r=ctx.state.repair;
    if(prompt){prompt.placeholder="Bạn muốn sửa lỗi gì?";prompt.setAttribute("aria-label","Bạn muốn sửa lỗi gì?");}
    if(submit){
      if(previousSubmitLabel===undefined)previousSubmitLabel=submit.textContent;
      submit.disabled=Boolean(ctx.state.pendingSubmit||ctx.state.streamBroken||r.busy||intakePending(r));
      submit.textContent=picker||!r.manualDetails?"Tiếp tục":"Gửi yêu cầu sửa lỗi";
    }
    if(!box)return;
    if(picker){ctx.clearEl(box);box.classList.add("hidden");return;}
    box.classList.toggle("hidden",!r.manualDetails);
    if(!ctx.byId("conv-repair-observed")){
      ctx.clearEl(box);box.setAttribute("data-repair-mounted","1");
      mountRepairChoices(ctx,box,r);
      mountRepairInput(box,r,"observed","Đã xảy ra điều gì?","observedText");
      mountRepairInput(box,r,"expected","Bạn mong đợi điều gì?","expectedText");
      var advanced=mk("details","conv-card");advanced.appendChild(mk("summary",null,"Nâng cao"));
      mountRepairInput(advanced,r,"check","Lệnh kiểm thử","failingCheck");
      mountRepairInput(advanced,r,"acceptance","Tiêu chí chấp nhận","acceptanceText");
      mountRepairInput(advanced,r,"ref","Đường dẫn hoặc liên kết tham chiếu","referenceText");box.appendChild(advanced);
      r.fieldsCatalog=r.catalog;
    }else if(r.fieldsCatalog!==r.catalog){
      var choices=ctx.byId("conv-repair-choices");
      if(choices)box.removeChild(choices);
      mountRepairChoices(ctx,box,r);r.fieldsCatalog=r.catalog;
    }
  }
`;
