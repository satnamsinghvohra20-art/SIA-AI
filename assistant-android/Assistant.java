package app.sia.assistant;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraManager;
import android.media.AudioManager;
import android.net.Uri;
import android.os.BatteryManager;
import android.os.Bundle;
import android.provider.AlarmClock;
import android.provider.CalendarContract;
import android.provider.MediaStore;
import android.provider.Settings;
import android.speech.RecognizerIntent;
import android.webkit.*;
import java.io.ByteArrayInputStream;
import java.util.ArrayList;
import org.json.JSONObject;

public class Assistant extends Activity {
    private static final String BASE="https://appassets.androidplatform.net/";
    private static final int VOICE=10, FLASH=11;
    private WebView view;
    private boolean torchRequested;
    private String torchId;

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        view=new WebView(this);
        view.setBackgroundColor(0xff101119);
        setContentView(view);
        view.setOnApplyWindowInsetsListener((v,insets)->{
            v.setPadding(insets.getSystemWindowInsetLeft(),insets.getSystemWindowInsetTop(),
                insets.getSystemWindowInsetRight(),insets.getSystemWindowInsetBottom());
            return insets;
        });
        WebSettings settings=view.getSettings();
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setJavaScriptEnabled(true);
        // Only these packaged resources are visible to the WebView. All external
        // pages open in a separate Android app with no access to the bridge.
        view.setWebViewClient(new WebViewClient(){
            @Override public boolean shouldOverrideUrlLoading(WebView v,String url){return true;}
            @Override public boolean shouldOverrideUrlLoading(WebView v,WebResourceRequest r){return true;}
            @Override public WebResourceResponse shouldInterceptRequest(WebView v,WebResourceRequest r){
                String url=r.getUrl().toString();
                for(String name:new String[]{"index.html","phone.css","phone.js"}){
                    if(!url.equals(BASE+name))continue;
                    String type=name.endsWith("html")?"text/html":name.endsWith("css")?"text/css":"application/javascript";
                    try{return new WebResourceResponse(type,"UTF-8",getAssets().open(name));}
                    catch(Exception ignored){break;}
                }
                return new WebResourceResponse("text/plain","UTF-8",new ByteArrayInputStream(new byte[0]));
            }
        });
        view.addJavascriptInterface(new Actions(),"SiaPhone");
        view.loadUrl(BASE+"index.html");
    }

    private void feedback(String text){
        if(!isFinishing() && !isDestroyed())view.evaluateJavascript("window.phoneFeedback("+JSONObject.quote(text)+")",null);
    }
    public class Actions {
        @JavascriptInterface public void exit(){runOnUiThread(()->finish());}
        @JavascriptInterface public void listen(){
            runOnUiThread(()->{
                Intent speech=new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                    .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL,RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                    .putExtra(RecognizerIntent.EXTRA_LANGUAGE,"en-IN")
                    .putExtra(RecognizerIntent.EXTRA_PROMPT,"Say a command for Sia");
                try{startActivityForResult(speech,VOICE);}
                catch(Exception e){feedback("Voice input unavailable. Use the keyboard microphone.");}
            });
        }
        @JavascriptInterface public void perform(String task,String text,String recipient){
            runOnUiThread(()->{
                if(isFinishing() || isDestroyed() || !hasWindowFocus())return;
                try{act(task,text,recipient);}
                catch(IllegalArgumentException e){feedback("Check the details and try again.");}
                catch(Exception e){feedback("Could not open that action. Check the installed app and permissions.");}
            });
        }
    }
    @Override protected void onActivityResult(int code,int result,Intent data){
        super.onActivityResult(code,result,data);
        if(code!=VOICE || result!=RESULT_OK || data==null)return;
        ArrayList<String> choices=data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
        if(choices!=null && !choices.isEmpty())
            view.evaluateJavascript("window.phoneSpeech("+JSONObject.quote(choices.get(0))+")",null);
    }
    private void browse(String url){startActivity(new Intent(Intent.ACTION_VIEW,Uri.parse(url)));}
    private int value(String s,int low,int high){
        int n=Integer.parseInt(s);
        if(n<low || n>high)throw new IllegalArgumentException();
        return n;
    }
    private void act(String task,String text,String recipient) throws Exception {
        if(task==null || text==null || recipient==null || text.length()>1600 || recipient.length()>160)
            throw new IllegalArgumentException();
        if((task.equals("dial") || task.equals("sms") || task.equals("whatsapp"))
            && !recipient.isEmpty() && !recipient.matches("[+][1-9][0-9]{10,14}"))throw new IllegalArgumentException();
        String query=Uri.encode(text);
        switch(task){
            case "chat":browse("https://sia-production-b745073e.up.railway.app/");break;
            case "web":browse("https://www.google.com/search?q="+query);break;
            case "maps":browse(text.isEmpty()?"https://www.google.com/maps":"https://www.google.com/maps/dir/?api=1&destination="+query);break;
            case "youtube":browse(text.isEmpty()?"https://www.youtube.com/":"https://www.youtube.com/results?search_query="+query);break;
            case "music":browse("https://open.spotify.com/search/"+query);break;
            case "whatsapp":{
                if(!recipient.isEmpty()){
                    browse("https://wa.me/"+recipient.substring(1)+(text.isEmpty()?"":"?text="+query));break;
                }
                Intent intent=text.isEmpty()?new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER):
                    new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT,text);
                try{startActivity(intent.setPackage("com.whatsapp"));}
                catch(android.content.ActivityNotFoundException e){startActivity(intent.setPackage("com.whatsapp.w4b"));}
                break;
            }
            case "dial":startActivity(new Intent(Intent.ACTION_DIAL,Uri.parse("tel:"+recipient)));break;
            case "sms":startActivity(new Intent(Intent.ACTION_SENDTO,Uri.parse("smsto:"+recipient)).putExtra("sms_body",text));break;
            case "mail":startActivity(new Intent(Intent.ACTION_SENDTO,Uri.parse("mailto:"+Uri.encode(recipient,"@")+"?body="+query)));break;
            case "camera":startActivity(new Intent(MediaStore.INTENT_ACTION_STILL_IMAGE_CAMERA));break;
            case "calculator":startActivity(Intent.makeMainSelectorActivity(Intent.ACTION_MAIN,Intent.CATEGORY_APP_CALCULATOR));break;
            case "wifi":startActivity(new Intent(Settings.ACTION_WIFI_SETTINGS));break;
            case "bluetooth":startActivity(new Intent(Settings.ACTION_BLUETOOTH_SETTINGS));break;
            case "calendar":startActivity(new Intent(Intent.ACTION_INSERT,CalendarContract.Events.CONTENT_URI)
                .putExtra(CalendarContract.Events.TITLE,text));break;
            case "timer":startActivity(new Intent(AlarmClock.ACTION_SET_TIMER)
                .putExtra(AlarmClock.EXTRA_LENGTH,60*value(text,1,1440)).putExtra(AlarmClock.EXTRA_SKIP_UI,false));break;
            case "alarm":{
                if(!text.matches("[0-9]{1,2}:[0-9]{2}"))throw new IllegalArgumentException();
                String[] parts=text.split(":");
                startActivity(new Intent(AlarmClock.ACTION_SET_ALARM).putExtra(AlarmClock.EXTRA_HOUR,value(parts[0],0,23))
                    .putExtra(AlarmClock.EXTRA_MINUTES,value(parts[1],0,59)).putExtra(AlarmClock.EXTRA_SKIP_UI,false));break;
            }
            case "volume":{
                AudioManager audio=(AudioManager)getSystemService(AUDIO_SERVICE);
                int stream=AudioManager.STREAM_MUSIC;
                int volume=Math.round(audio.getStreamMaxVolume(stream)*value(text,0,100)/100f);
                audio.setStreamVolume(stream,volume,AudioManager.FLAG_SHOW_UI);
                feedback("Media volume "+audio.getStreamVolume(stream)+" of "+audio.getStreamMaxVolume(stream));break;
            }
            case "battery":{
                BatteryManager battery=(BatteryManager)getSystemService(BATTERY_SERVICE);
                int level=battery.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY);
                feedback((level>=0 && level<=100?level+"%":"Battery level unavailable")+(battery.isCharging()?" · Charging":" · On battery"));break;
            }
            case "torch":{
                if(!text.equalsIgnoreCase("on")&&!text.equalsIgnoreCase("off")){feedback("Enter on or off.");return;}
                torchRequested=text.equalsIgnoreCase("on");
                if(checkSelfPermission(Manifest.permission.CAMERA)!=PackageManager.PERMISSION_GRANTED){
                    requestPermissions(new String[]{Manifest.permission.CAMERA},FLASH);
                }else setTorch(torchRequested);
                break;
            }
            default:feedback("Choose a supported phone action.");
        }
    }
    private void setTorch(boolean on){
        try{
            CameraManager cm=(CameraManager)getSystemService(CAMERA_SERVICE);
            for(String id:cm.getCameraIdList()){
                CameraCharacteristics info=cm.getCameraCharacteristics(id);
                if(Boolean.TRUE.equals(info.get(CameraCharacteristics.FLASH_INFO_AVAILABLE))
                    && Integer.valueOf(CameraCharacteristics.LENS_FACING_BACK).equals(info.get(CameraCharacteristics.LENS_FACING))){
                    cm.setTorchMode(id,on);
                    torchId=on?id:null;
                    feedback(on?"Flashlight on. It turns off when you exit Sia.":"Flashlight off.");return;
                }
            }
        }catch(Exception ignored){}
        feedback("Flashlight unavailable. Check camera permission or close the camera.");
    }
    @Override public void onRequestPermissionsResult(int request,String[] permissions,int[] grants){
        super.onRequestPermissionsResult(request,permissions,grants);
        if(request==FLASH){
            if(grants.length>0 && grants[0]==PackageManager.PERMISSION_GRANTED)setTorch(torchRequested);
            else feedback("Android needs camera permission for the flashlight.");
        }
    }
    @Override public void onBackPressed(){view.evaluateJavascript("window.phoneBack()",null);}
    @Override protected void onDestroy(){
        if(torchId!=null)setTorch(false);
        view.removeJavascriptInterface("SiaPhone");
        view.destroy();
        super.onDestroy();
    }
}
