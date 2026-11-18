/* OS-only N-API adapter. The caller process owns every lock handle. */
#include <node_api.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <wincrypt.h>
#include <aclapi.h>
#include <sddl.h>
#include <wchar.h>
typedef HANDLE lock_value;
#define CLOSED_LOCK INVALID_HANDLE_VALUE
#else
#include <Security/Security.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <sys/acl.h>
#include <unistd.h>
#include <fcntl.h>
#include <errno.h>
#include <pthread.h>
typedef int lock_value;
#define CLOSED_LOCK (-1)
#endif
typedef struct { lock_value value; } held_lock;
static const napi_type_tag lock_tag = {0x6c6f6f6d61757468ULL, 0x6c6f636b76310001ULL};
static napi_value failure(napi_env env, long code) {
    char message[32]; snprintf(message, sizeof(message), "%ld", code);
    napi_throw_error(env, "AUTH_NATIVE_OS", message); return NULL;
}
static napi_value invalid(napi_env env) {
    napi_throw_type_error(env, "AUTH_NATIVE_ARGUMENT", "Invalid native auth-store argument"); return NULL;
}
static int args(napi_env env, napi_callback_info info, size_t count, napi_value *values) {
    size_t actual = count + 1; napi_value all[4];
    if (count > 3 || napi_get_cb_info(env, info, &actual, all, NULL, NULL) != napi_ok || actual != count) return 0;
    for (size_t i = 0; i < count; i++) values[i] = all[i];
    return 1;
}
static int text(napi_env env, napi_value value, char *buffer, size_t capacity) {
    size_t size = 0;
    return napi_get_value_string_utf8(env, value, NULL, 0, &size) == napi_ok && size > 0 && size < capacity
        && napi_get_value_string_utf8(env, value, buffer, capacity, &size) == napi_ok && strlen(buffer) == size;
}
static napi_value nothing(napi_env env) { napi_value value; napi_get_undefined(env, &value); return value; }
static void release(held_lock *lock) {
    if (lock->value == CLOSED_LOCK) return;
#ifdef _WIN32
    CloseHandle(lock->value);
#else
    close(lock->value);
#endif
    lock->value = CLOSED_LOCK;
}
static void finalize(napi_env env, void *data, void *hint) {
    (void)env; (void)hint; held_lock *lock = data; release(lock); free(lock);
}
#ifdef _WIN32
static int wide_path(const char *input, wchar_t *output) {
    if (!((strlen(input) > 2 && input[1] == ':' && (input[2] == '\\' || input[2] == '/')) || !strncmp(input, "\\\\", 2))) return 0;
    return MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, input, -1, output, 32768) > 0;
}
#endif
static napi_value try_lock(napi_env env, napi_callback_info info) {
    napi_value value; char path[32768]; lock_value native;
    if (!args(env, info, 1, &value) || !text(env, value, path, sizeof(path))) return invalid(env);
#ifdef _WIN32
    wchar_t wide[32768]; if (!wide_path(path, wide)) return invalid(env);
    native = CreateFileW(wide, GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, NULL,
        OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT, NULL);
    if (native == CLOSED_LOCK) return failure(env, GetLastError());
    BY_HANDLE_FILE_INFORMATION file;
    if (!GetFileInformationByHandle(native, &file)) { DWORD code = GetLastError(); CloseHandle(native); return failure(env, code); }
    if (file.dwFileAttributes & (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DIRECTORY)) { CloseHandle(native); return failure(env, ERROR_ACCESS_DENIED); }
    OVERLAPPED overlapped = {0};
    if (!LockFileEx(native, LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY, 0, 1, 0, &overlapped)) {
        DWORD code = GetLastError(); CloseHandle(native);
        if (code != ERROR_LOCK_VIOLATION) return failure(env, code);
        napi_get_null(env, &value); return value;
    }
#else
    if (path[0] != '/') return invalid(env);
    native = open(path, O_CREAT | O_RDWR | O_NOFOLLOW | O_CLOEXEC, 0600);
    if (native < 0) return failure(env, errno);
    struct stat file;
    if (fstat(native, &file)) { int code = errno; close(native); return failure(env, code); }
    if (!S_ISREG(file.st_mode) || file.st_uid != geteuid() || (file.st_mode & 077)) { close(native); return failure(env, EACCES); }
    if (flock(native, LOCK_EX | LOCK_NB)) {
        int code = errno; close(native);
        if (code != EWOULDBLOCK && code != EAGAIN) return failure(env, code);
        napi_get_null(env, &value); return value;
    }
#endif
    held_lock *lock = malloc(sizeof(*lock));
    if (!lock) {
#ifdef _WIN32
        CloseHandle(native);
#else
        close(native);
#endif
        return failure(env, 12);
    }
    lock->value = native;
    if (napi_create_external(env, lock, finalize, NULL, &value) != napi_ok) { finalize(env, lock, NULL); return invalid(env); }
    if (napi_type_tag_object(env, value, &lock_tag) != napi_ok) return invalid(env);
    return value;
}
static napi_value unlock(napi_env env, napi_callback_info info) {
    napi_value value; bool tagged = false; held_lock *lock;
    if (!args(env, info, 1, &value) || napi_check_object_type_tag(env, value, &lock_tag, &tagged) != napi_ok || !tagged
        || napi_get_value_external(env, value, (void **)&lock) != napi_ok) return invalid(env);
    release(lock); return nothing(env);
}
static napi_value private_directory(napi_env env, napi_callback_info info) {
    napi_value value; char path[32768];
    if (!args(env, info, 1, &value) || !text(env, value, path, sizeof(path))) return invalid(env);
#ifdef _WIN32
    wchar_t wide[32768]; if (!wide_path(path, wide)) return invalid(env);
    HANDLE token; DWORD size = 0;
    if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) return failure(env, GetLastError());
    GetTokenInformation(token, TokenUser, NULL, 0, &size);
    TOKEN_USER *user = malloc(size);
    if (!user) { CloseHandle(token); return failure(env, ERROR_OUTOFMEMORY); }
    if (!GetTokenInformation(token, TokenUser, user, size, &size)) { DWORD code = GetLastError(); free(user); CloseHandle(token); return failure(env, code); }
    CloseHandle(token);
    LPWSTR sid = NULL; PSECURITY_DESCRIPTOR descriptor = NULL; long code = 0;
    if (!ConvertSidToStringSidW(user->User.Sid, &sid)) code = GetLastError();
    if (!code) {
        wchar_t sddl[512]; swprintf_s(sddl, 512, L"O:%lsD:P(A;OICI;FA;;;%ls)", sid, sid);
        if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl, SDDL_REVISION_1, &descriptor, NULL)) code = GetLastError();
    }
    if (!code) {
        SECURITY_ATTRIBUTES attributes = {sizeof(attributes), descriptor, FALSE};
        if (!CreateDirectoryW(wide, &attributes) && GetLastError() != ERROR_ALREADY_EXISTS) code = GetLastError();
    }
    if (descriptor) LocalFree(descriptor);
    if (sid) LocalFree(sid);
    DWORD attributes = GetFileAttributesW(wide);
    if (!code && (attributes == INVALID_FILE_ATTRIBUTES || !(attributes & FILE_ATTRIBUTE_DIRECTORY) || (attributes & FILE_ATTRIBUTE_REPARSE_POINT))) code = ERROR_ACCESS_DENIED;
    PACL dacl = NULL; PSID owner = NULL; descriptor = NULL;
    if (!code) code = GetNamedSecurityInfoW(wide, SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION, &owner, NULL, &dacl, NULL, &descriptor);
    if (!code && (!dacl || !owner || !EqualSid(owner, user->User.Sid))) code = ERROR_ACCESS_DENIED;
    SECURITY_DESCRIPTOR_CONTROL control = 0; DWORD revision = 0;
    if (!code && (!GetSecurityDescriptorControl(descriptor, &control, &revision) || !(control & SE_DACL_PROTECTED))) code = ERROR_ACCESS_DENIED;
    if (!code) for (DWORD i = 0; i < dacl->AceCount; i++) {
        void *ace; if (!GetAce(dacl, i, &ace)) { code = GetLastError(); break; }
        ACE_HEADER *header = ace;
        if (header->AceType != ACCESS_ALLOWED_ACE_TYPE || !EqualSid(&((ACCESS_ALLOWED_ACE *)ace)->SidStart, user->User.Sid)) { code = ERROR_ACCESS_DENIED; break; }
    }
    if (descriptor) LocalFree(descriptor);
    free(user); if (code) return failure(env, code);
#else
    if (path[0] != '/') return invalid(env);
    if (mkdir(path, 0700) && errno != EEXIST) return failure(env, errno);
    int fd = open(path, O_RDONLY | O_NOFOLLOW | O_DIRECTORY | O_CLOEXEC);
    if (fd < 0) return failure(env, errno);
    struct stat file; int code = 0;
    if (fstat(fd, &file)) code = errno;
    else if (file.st_uid != geteuid()) code = EACCES;
    else if (fchmod(fd, 0700)) code = errno;
    if (!code) {
        acl_t empty = acl_init(0);
        if (!empty) code = errno;
        else {
            if (acl_set_fd_np(fd, empty, ACL_TYPE_EXTENDED)) code = errno;
            acl_free(empty);
        }
    }
    if (!code) {
        acl_t actual = acl_get_fd_np(fd, ACL_TYPE_EXTENDED);
        if (!actual) { if (errno != ENOENT) code = errno; }
        else {
            acl_entry_t entry;
            int found = acl_get_entry(actual, ACL_FIRST_ENTRY, &entry);
            /* Darwin returns 0 for an entry and -1/ENOENT for an empty ACL. */
            if (found == 0) code = EACCES;
            else if (errno != ENOENT) code = errno;
            acl_free(actual);
        }
    }
    close(fd); if (code) return failure(env, code);
#endif
    return nothing(env);
}
#ifdef _WIN32
static napi_value commit_file(napi_env env, napi_callback_info info) {
    napi_value values[3]; char path[32768]; void *bytes; size_t length; bool create;
    if (!args(env, info, 3, values) || !text(env, values[0], path, sizeof(path))
        || napi_get_buffer_info(env, values[1], &bytes, &length) != napi_ok || !length || length > 1048576
        || napi_get_value_bool(env, values[2], &create) != napi_ok) return invalid(env);
    wchar_t wide[32768], parent[MAX_PATH], temporary[MAX_PATH];
    if (!wide_path(path, wide)) return invalid(env);
    wchar_t *slash = wcsrchr(wide, L'\\'), *forward = wcsrchr(wide, L'/');
    if (forward && (!slash || forward > slash)) slash = forward;
    if (!slash || (size_t)(slash - wide) >= MAX_PATH) return failure(env, ERROR_FILENAME_EXCED_RANGE);
    size_t parent_length = (size_t)(slash - wide);
    wmemcpy(parent, wide, parent_length); parent[parent_length] = 0;
    if (!GetTempFileNameW(parent, L"las", 0, temporary)) return failure(env, GetLastError());
    DWORD code = 0;
    HANDLE file = CreateFileW(temporary, GENERIC_WRITE, 0, NULL, OPEN_EXISTING,
        FILE_ATTRIBUTE_NORMAL | FILE_FLAG_WRITE_THROUGH | FILE_FLAG_OPEN_REPARSE_POINT, NULL);
    if (file == INVALID_HANDLE_VALUE) code = GetLastError();
    else {
        BY_HANDLE_FILE_INFORMATION file_info;
        if (!GetFileInformationByHandle(file, &file_info)) code = GetLastError();
        else if (file_info.dwFileAttributes & (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DIRECTORY)) code = ERROR_ACCESS_DENIED;
        DWORD offset = 0;
        while (!code && offset < (DWORD)length) {
            DWORD written = 0;
            if (!WriteFile(file, (BYTE *)bytes + offset, (DWORD)length - offset, &written, NULL)) code = GetLastError();
            else if (!written) code = ERROR_WRITE_FAULT;
            else offset += written;
        }
        if (!code && !FlushFileBuffers(file)) code = GetLastError();
        if (!CloseHandle(file) && !code) code = GetLastError();
    }
    if (!code && !MoveFileExW(temporary, wide, MOVEFILE_WRITE_THROUGH | (create ? 0 : MOVEFILE_REPLACE_EXISTING))) code = GetLastError();
    /* Never remove the destination: a failed move can have an unknown result. */
    DeleteFileW(temporary);
    if (code) return failure(env, code);
    return nothing(env);
}
static napi_value crypt(napi_env env, napi_callback_info info, int decrypt) {
    napi_value value; void *bytes; size_t length;
    if (!args(env, info, 1, &value) || napi_get_buffer_info(env, value, &bytes, &length) != napi_ok || !length || length > 1048576) return invalid(env);
    DATA_BLOB input = {(DWORD)length, bytes}, output = {0, NULL};
    BOOL ok = decrypt ? CryptUnprotectData(&input, NULL, NULL, NULL, NULL, CRYPTPROTECT_UI_FORBIDDEN, &output)
        : CryptProtectData(&input, NULL, NULL, NULL, NULL, CRYPTPROTECT_UI_FORBIDDEN, &output);
    if (!ok) return failure(env, GetLastError());
    napi_status status = napi_create_buffer_copy(env, output.cbData, output.pbData, NULL, &value);
    SecureZeroMemory(output.pbData, output.cbData); LocalFree(output.pbData);
    if (status != napi_ok) return invalid(env);
    return value;
}
static napi_value protect(napi_env env, napi_callback_info info) { return crypt(env, info, 0); }
static napi_value unprotect(napi_env env, napi_callback_info info) { return crypt(env, info, 1); }
#else
static pthread_mutex_t keychain_interaction_mutex = PTHREAD_MUTEX_INITIALIZER;
static OSStatus read_key(SecKeychainRef chain, const char *service, unsigned char key[32]) {
    UInt32 length = 0; void *bytes = NULL;
    OSStatus status = SecKeychainFindGenericPassword(chain, (UInt32)strlen(service), service, 14, "session-v1-key", &length, &bytes, NULL);
    if (!status) { if (length == 32 && bytes) memcpy(key, bytes, 32); else status = errSecDecode; }
    if (bytes) SecKeychainItemFreeContent(NULL, bytes);
    return status;
}
static napi_value master_key(napi_env env, napi_callback_info info) {
    napi_value values[2], value; char scope[32], path[32768]; size_t count = 1;
#ifdef LOOM_AUTH_NATIVE_TESTING
    count = 2;
#endif
    if (!args(env, info, count, values) || !text(env, values[0], scope, sizeof(scope))
        || (strcmp(scope, "production") && strcmp(scope, "development") && strcmp(scope, "e2e"))) return invalid(env);
#ifdef LOOM_AUTH_NATIVE_TESTING
    if (!text(env, values[1], path, sizeof(path)) || path[0] != '/') return invalid(env);
#else
    (void)path;
#endif
    pthread_mutex_lock(&keychain_interaction_mutex);
    Boolean previous_interaction = false;
    OSStatus status = SecKeychainGetUserInteractionAllowed(&previous_interaction);
    if (!status) status = SecKeychainSetUserInteractionAllowed(false);
    if (status) { pthread_mutex_unlock(&keychain_interaction_mutex); return failure(env, status); }
    SecKeychainRef chain = NULL;
#ifdef LOOM_AUTH_NATIVE_TESTING
    status = SecKeychainOpen(path, &chain);
#else
    status = SecKeychainCopyDefault(&chain);
#endif
    if (status) {
        SecKeychainSetUserInteractionAllowed(previous_interaction);
        pthread_mutex_unlock(&keychain_interaction_mutex);
        return failure(env, status);
    }
    char service[96]; snprintf(service, sizeof(service), "tech.aicoda.loom.auth-store.%s", scope);
    unsigned char key[32] = {0}; status = read_key(chain, service, key);
    if (status == errSecItemNotFound) {
        status = SecRandomCopyBytes(kSecRandomDefault, sizeof(key), key);
        if (!status) {
            status = SecKeychainAddGenericPassword(chain, (UInt32)strlen(service), service, 14, "session-v1-key", sizeof(key), key, NULL);
            if (!status || status == errSecDuplicateItem) status = read_key(chain, service, key);
        }
    }
    napi_status copied = status ? napi_generic_failure : napi_create_buffer_copy(env, sizeof(key), key, NULL, &value);
    volatile unsigned char *wipe = key;
    for (size_t i = 0; i < sizeof(key); i++) wipe[i] = 0;
    CFRelease(chain);
    OSStatus restored = SecKeychainSetUserInteractionAllowed(previous_interaction);
    pthread_mutex_unlock(&keychain_interaction_mutex);
    if (!status && restored) status = restored;
    if (status) return failure(env, status);
    if (copied != napi_ok) return invalid(env);
    return value;
}
#endif
static napi_value unsupported(napi_env env, napi_callback_info info) {
    (void)info;
#ifdef _WIN32
    return failure(env, ERROR_NOT_SUPPORTED);
#else
    return failure(env, ENOTSUP);
#endif
}
#if defined(LOOM_AUTH_NATIVE_TESTING) && !defined(_WIN32)
static napi_value interaction_allowed(napi_env env, napi_callback_info info) {
    (void)info; Boolean allowed = false; napi_value value;
    OSStatus status = SecKeychainGetUserInteractionAllowed(&allowed);
    if (status) return failure(env, status);
    napi_get_boolean(env, allowed, &value); return value;
}
#endif
static napi_value initialize(napi_env env, napi_value exports) {
    napi_property_descriptor properties[] = {
        {"tryLock", NULL, try_lock, NULL, NULL, NULL, napi_default, NULL},
        {"unlock", NULL, unlock, NULL, NULL, NULL, napi_default, NULL},
        {"ensurePrivateDirectory", NULL, private_directory, NULL, NULL, NULL, napi_default, NULL},
#ifdef _WIN32
        {"protect", NULL, protect, NULL, NULL, NULL, napi_default, NULL},
        {"commitFile", NULL, commit_file, NULL, NULL, NULL, napi_default, NULL},
        {"unprotect", NULL, unprotect, NULL, NULL, NULL, napi_default, NULL},
        {"masterKey", NULL, unsupported, NULL, NULL, NULL, napi_default, NULL},
#else
        {"masterKey", NULL, master_key, NULL, NULL, NULL, napi_default, NULL},
        {"commitFile", NULL, unsupported, NULL, NULL, NULL, napi_default, NULL},
        {"protect", NULL, unsupported, NULL, NULL, NULL, napi_default, NULL},
        {"unprotect", NULL, unsupported, NULL, NULL, NULL, napi_default, NULL},
#ifdef LOOM_AUTH_NATIVE_TESTING
        {"interactionAllowedForTest", NULL, interaction_allowed, NULL, NULL, NULL, napi_default, NULL},
#endif
#endif
    };
    if (napi_define_properties(env, exports, sizeof(properties) / sizeof(properties[0]), properties) != napi_ok) return invalid(env);
    return exports;
}
NAPI_MODULE(NODE_GYP_MODULE_NAME, initialize)
