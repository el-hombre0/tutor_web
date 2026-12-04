import { Module } from '@nestjs/common';
import { MaterialLibraryController } from './material-library.controller.js';
import { MaterialLibrary } from './material-library.service.js';
import { materialUploadConfigToken, readMaterialUploadConfig, type MaterialUploadConfig } from './material-upload-config.js';
import { MaterialUploads } from './material-uploads.service.js';
import { MaterialsController } from './materials.controller.js';
import { LocalPrivateFileStorage, privateFileStorageToken } from './private-file-storage.js';

@Module({
  controllers: [MaterialsController, MaterialLibraryController],
  providers: [
    MaterialUploads,
    MaterialLibrary,
    { provide: materialUploadConfigToken(), useFactory: () => readMaterialUploadConfig(process.env) },
    {
      provide: privateFileStorageToken(),
      inject: [materialUploadConfigToken()],
      useFactory: (config: MaterialUploadConfig) => LocalPrivateFileStorage.create(config.directory),
    },
  ],
})
export class MaterialsModule {}
