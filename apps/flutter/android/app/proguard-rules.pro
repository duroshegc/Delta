# MediaPipe finds these by name from its native code.
-keep class com.google.mediapipe.** { *; }
-keep class com.google.protobuf.** { *; }
-dontwarn com.google.mediapipe.proto.**
# Its logger looks for its own name on the stack, and stops the models without it.
-keep class com.google.common.flogger.** { *; }
