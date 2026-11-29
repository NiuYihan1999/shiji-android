package cn.shiji.journal;

/** UTF-16 chunk geometry shared by inbound assembly and outbound slicing.
 * Offsets are code units, not bytes; valid surrogate pairs stay together. */
final class BackupChunkBuffer {
    static final int CHUNK=32*1024;
    // Allows JSON escaping or an export's base64 expansion of the 64 MiB
    // physical file limit. The bridge also checks device heap availability.
    static final int MAX=128*1024*1024;
    static final int AGGREGATE=24*1024*1024;
    static final int JOBS=12;
    static final long TIMEOUT=120000L;

    final int total;
    private final StringBuilder text;

    BackupChunkBuffer(int total) {
        if(total<=CHUNK || total>MAX)throw new IllegalArgumentException();
        this.total=total;
        text=new StringBuilder(total);
    }
    static boolean validPiece(int offset,int total,String piece) {
        if(total<=CHUNK || total>MAX || offset<0 || offset>=total ||
                piece==null || piece.isEmpty() || piece.length()>CHUNK || piece.length()>total-offset)
            return false;
        int end=offset+piece.length();
        if(end<total && piece.length()<CHUNK-1)return false;
        // JSON.stringify escapes unpaired surrogates on supported WebViews.
        // Reject malformed/chopped pairs rather than silently substitute them.
        for(int i=0;i<piece.length();i++) {
            char c=piece.charAt(i);
            if(Character.isHighSurrogate(c)) {
                if(i+1>=piece.length() || !Character.isLowSurrogate(piece.charAt(++i)))return false;
            } else if(Character.isLowSurrogate(c))return false;
        }
        return true;
    }
    boolean append(int offset,String piece) {
        if(offset!=text.length() || !validPiece(offset,total,piece))return false;
        text.append(piece);
        return true;
    }
    boolean complete() { return text.length()==total; }
    String result() {
        if(!complete())throw new IllegalStateException();
        return text.toString();
    }
    static int end(String text,int offset) {
        int end=Math.min(text.length(),offset+CHUNK);
        if(end<text.length() && Character.isHighSurrogate(text.charAt(end-1)) &&
                Character.isLowSurrogate(text.charAt(end)))end--;
        return end;
    }
}
