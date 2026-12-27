/** Classic Studio keeps history permission separate from setup retries. */
export const TASK_HISTORY_UI = String.raw`
  function showHistoryOffer(active,target,history){
    workspaceRequest=null;
    workspaceStatus.textContent="This shallow clone needs full history for isolated repair. Questions remain available. ";
    if(!history){
      workspaceStatus.append("Check the configured remote and fetch full history manually, then reselect the project.");
      return;
    }
    var fetchButton=h("button","","Fetch full history");
    fetchButton.type="button";
    workspaceStatus.appendChild(fetchButton);
    fetchButton.onclick=async function(){
      if(active!==state||target!==state.target||active.preparing||!fetchButton.isConnected)return;
      if(!window.confirm("Fetch full history from origin? This may use the network and download a large history. It updates local Git objects and shallow metadata, leaving branches, staged changes and working files in place."))return;
      active.preparing=true;
      workspaceStatus.textContent="Fetching history…";
      renderPreparation(target);
      var message="History unavailable. Check the remote or fetch manually, then reselect the project.";
      try{
        var reply=await apiCall("workspace",{},{selection:target.selection,history:history,confirm:true}).catch(function(){return null;});
        if(reply?.status==="fetched")message="Full history available. Start isolated repair again when ready.";
      }finally{
        active.preparing=false;
        if(active===state&&target===state.target)workspaceStatus.textContent=message;
        renderPreparation(state.target);
      }
    };
  }
`;
