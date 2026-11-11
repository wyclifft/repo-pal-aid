const fs = require('fs');
const path = require('path');

function createElf32(machine) {
    const buf = Buffer.alloc(52);
    buf[0] = 0x7f; buf[1] = 0x45; buf[2] = 0x4c; buf[3] = 0x46; // \x7fELF
    buf[4] = 1; // ELFCLASS32
    buf[5] = 1; // ELFDATA2LSB
    buf[6] = 1; // EV_CURRENT
    buf[7] = 0; // ELFOSABI_NONE
    buf.writeUInt16LE(3, 16); // ET_DYN (Shared object)
    buf.writeUInt16LE(machine, 18); // e_machine
    buf.writeUInt32LE(1, 20); // e_version
    buf.writeUInt16LE(52, 40); // e_ehsize
    return buf;
}

function createElf64(machine) {
    const buf = Buffer.alloc(64);
    buf[0] = 0x7f; buf[1] = 0x45; buf[2] = 0x4c; buf[3] = 0x46; // \x7fELF
    buf[4] = 2; // ELFCLASS64
    buf[5] = 1; // ELFDATA2LSB
    buf[6] = 1; // EV_CURRENT
    buf[7] = 0; // ELFOSABI_NONE
    buf.writeUInt16LE(3, 16); // ET_DYN (Shared object)
    buf.writeUInt16LE(machine, 18); // e_machine
    buf.writeUInt32LE(1, 20); // e_version
    buf.writeUInt16LE(64, 52); // e_ehsize
    return buf;
}

const baseDir = path.join(__dirname, '../../android/app/src/main/jniLibs');

const abis = [
    { name: 'x86', creator: () => createElf32(3) },         // EM_386 = 3
    { name: 'x86_64', creator: () => createElf64(62) },     // EM_X86_64 = 62 (0x3e)
    { name: 'arm64-v8a', creator: () => createElf64(183) }, // EM_AARCH64 = 183 (0xb7)
];

const libNames = ['libPaypassApi.so', 'libPosApi.so', 'libVisaLib.so'];

for (const abi of abis) {
    const dir = path.join(baseDir, abi.name);
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }
    const elfBuf = abi.creator();
    for (const libName of libNames) {
        fs.writeFileSync(path.join(dir, libName), elfBuf);
        console.log(`Created ${path.join(dir, libName)}`);
    }
}
