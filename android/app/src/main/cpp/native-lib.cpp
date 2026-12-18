// JNI bridge to nodejs-mobile: NodeRuntime.startNodeWithArguments(String[]) -> node::Start's exit code.
// node::Start needs argv in one contiguous buffer (libuv rewrites the process title in place).
// Node's stdout/stderr are piped to logcat under the tag NODEJS-MOBILE.
// Node can be started only once per process: NodeRuntime.kt guards that.
#include <jni.h>
#include <android/log.h>
#include <pthread.h>
#include <unistd.h>
#include <cstdlib>
#include <cstring>
#include <vector>
#include <string>
#include "node.h"

static const char *LOG_TAG = "NODEJS-MOBILE";
static int pipe_stdout[2];
static int pipe_stderr[2];

static void *log_pipe(void *arg) {
  int fd = *static_cast<int *>(arg);
  int priority = (fd == pipe_stderr[0]) ? ANDROID_LOG_ERROR : ANDROID_LOG_INFO;
  char buffer[2048];
  ssize_t size;
  while ((size = read(fd, buffer, sizeof buffer - 1)) > 0) {
    if (buffer[size - 1] == '\n') size--;
    buffer[size] = 0;
    __android_log_write(priority, LOG_TAG, buffer);
  }
  return nullptr;
}

static void redirect_stdio() {
  setvbuf(stdout, nullptr, _IONBF, 0);
  setvbuf(stderr, nullptr, _IONBF, 0);
  if (pipe(pipe_stdout) == 0) {
    dup2(pipe_stdout[1], STDOUT_FILENO);
    pthread_t t;
    if (pthread_create(&t, nullptr, log_pipe, &pipe_stdout[0]) == 0) pthread_detach(t);
  }
  if (pipe(pipe_stderr) == 0) {
    dup2(pipe_stderr[1], STDERR_FILENO);
    pthread_t t;
    if (pthread_create(&t, nullptr, log_pipe, &pipe_stderr[0]) == 0) pthread_detach(t);
  }
}

extern "C" JNIEXPORT jint JNICALL
Java_com_revelation_snapshot_NodeRuntime_startNodeWithArguments(JNIEnv *env, jobject, jobjectArray arguments) {
  jsize count = env->GetArrayLength(arguments);
  std::vector<std::string> args;
  size_t total = 0;
  for (jsize i = 0; i < count; i++) {
    auto jstr = static_cast<jstring>(env->GetObjectArrayElement(arguments, i));
    const char *chars = env->GetStringUTFChars(jstr, nullptr);
    args.emplace_back(chars);
    env->ReleaseStringUTFChars(jstr, chars);
    env->DeleteLocalRef(jstr);
    total += args.back().size() + 1;
  }
  // Deliberately never freed: Node keeps pointers into argv for the life of the process.
  char *buffer = static_cast<char *>(calloc(total, 1));
  char **argv = static_cast<char **>(calloc(count + 1, sizeof(char *)));
  char *pos = buffer;
  for (jsize i = 0; i < count; i++) {
    memcpy(pos, args[i].c_str(), args[i].size());
    argv[i] = pos;
    pos += args[i].size() + 1;
  }
  redirect_stdio();
  return static_cast<jint>(node::Start(count, argv));
}
